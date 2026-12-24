import { adminDb, checkAdminDbAvailable, isFirestoreNotFoundOrDeniedError, markAdminDbUnavailable } from './firebaseAdmin';

export const NOTIFICATION_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
const BID_NOTIF_THROTTLE_MS = 30 * 1000; // Max 1 new-bid notification per auction per 30s

// Per-auction 30s throttle timestamp cache
const lastBidNotifByVehicle = new Map<string, number>();

// Cached staff UIDs so admin alerts land inside actual staff notifications/{uid}/items
let cachedStaffUids: string[] = [];
let cachedStaffFetchedAt = 0;
const STAFF_CACHE_TTL_MS = 5 * 60 * 1000;

export interface ServerNotificationInput {
  type: string;
  title: string;
  message: string;
  createdAt?: number;
  expiresAt?: number;
  link?: string;
  actorId?: string;
  actorUsername?: string;
  actorAvatar?: string;
  vehicleId?: string;
  vehicleTitle?: string;
  vehicleImage?: string;
  amount?: number;
  count?: number;
  severity?: 'info' | 'success' | 'warning' | 'error';
  broadcast?: boolean;
  appealId?: string;
  channel?: string;
}

export function getUserNotificationCollection(userId: string) {
  return adminDb.collection('notifications').doc(String(userId).trim()).collection('items');
}

export function buildNotificationDocData(userId: string, input: ServerNotificationInput) {
  const now = Number(input.createdAt || Date.now());
  const expiresAt = Number(input.expiresAt || now + NOTIFICATION_TTL_MS);
  const clean: Record<string, any> = {
    userId: String(userId).trim(),
    type: String(input.type || 'system').slice(0, 64),
    title: String(input.title || 'Update').slice(0, 140),
    message: String(input.message || '').slice(0, 600),
    createdAt: now,
    expiresAt,
    read: false,
    seen: false,
  };

  if (input.link) clean.link = String(input.link).slice(0, 200);
  if (input.actorId) clean.actorId = String(input.actorId).slice(0, 128);
  if (input.actorUsername) clean.actorUsername = String(input.actorUsername).slice(0, 64);
  if (input.actorAvatar) clean.actorAvatar = String(input.actorAvatar).slice(0, 1000);
  if (input.vehicleId) clean.vehicleId = String(input.vehicleId).slice(0, 128);
  if (input.vehicleTitle) clean.vehicleTitle = String(input.vehicleTitle).slice(0, 180);
  if (input.vehicleImage) clean.vehicleImage = String(input.vehicleImage).slice(0, 1000);
  if (typeof input.amount === 'number' && Number.isFinite(input.amount)) clean.amount = input.amount;
  if (typeof input.count === 'number' && Number.isFinite(input.count)) clean.count = input.count;
  if (input.severity) clean.severity = input.severity;
  if (input.broadcast) clean.broadcast = true;
  if (input.appealId) clean.appealId = String(input.appealId);
  if (input.channel) clean.channel = String(input.channel);

  return clean;
}

export function setNotificationInTx(
  tx: FirebaseFirestore.Transaction,
  userId: string,
  input: ServerNotificationInput,
  docId?: string
) {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const col = getUserNotificationCollection(uid);
  const ref = docId ? col.doc(docId) : col.doc();
  tx.set(ref, buildNotificationDocData(uid, input), docId ? { merge: true } : undefined);
}

export function setNotificationInBatch(
  batch: FirebaseFirestore.WriteBatch,
  userId: string,
  input: ServerNotificationInput,
  docId?: string
) {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const col = getUserNotificationCollection(uid);
  const ref = docId ? col.doc(docId) : col.doc();
  batch.set(ref, buildNotificationDocData(uid, input), docId ? { merge: true } : undefined);
}

export async function writeUserNotification(
  userId: string,
  input: ServerNotificationInput,
  options?: { docId?: string; mergeCount?: boolean }
): Promise<string | null> {
  const uid = String(userId || '').trim();
  if (!uid) return null;
  if (!(await checkAdminDbAvailable())) return null;

  try {
    const col = getUserNotificationCollection(uid);
    if (options?.docId) {
      const ref = col.doc(options.docId);
      if (options.mergeCount) {
        await adminDb.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const prevCount = snap.exists ? Math.max(1, Number(snap.data()?.count || 1)) : 0;
          const payload = buildNotificationDocData(uid, {
            ...input,
            count: prevCount + 1,
          });
          tx.set(ref, payload, { merge: true });
        });
      } else {
        await ref.set(buildNotificationDocData(uid, input), { merge: true });
      }
      return ref.id;
    }

    const ref = col.doc();
    await ref.set(buildNotificationDocData(uid, input));
    return ref.id;
  } catch (err) {
    if (isFirestoreNotFoundOrDeniedError(err)) {
      markAdminDbUnavailable(err);
    } else {
      console.warn('[NotificationService] writeUserNotification warning:', err);
    }
    return null;
  }
}

export async function getStaffUserIds(force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && cachedStaffUids.length > 0 && now - cachedStaffFetchedAt < STAFF_CACHE_TTL_MS) {
    return cachedStaffUids;
  }
  if (!(await checkAdminDbAvailable())) return cachedStaffUids;

  try {
    const snap = await adminDb
      .collection('users')
      .where('role', 'in', ['admin', 'finance', 'accountant', 'support', 'employee'])
      .limit(25)
      .get();

    const ids = snap.docs
      .filter((d) => !d.data()?.isDeleted)
      .map((d) => d.id);

    cachedStaffUids = ids;
    cachedStaffFetchedAt = now;
    return ids;
  } catch (err) {
    console.warn('[NotificationService] Failed resolving staff UIDs:', err);
    return cachedStaffUids;
  }
}

export async function notifyStaffUsers(input: ServerNotificationInput): Promise<void> {
  const staffIds = await getStaffUserIds();
  if (staffIds.length === 0) return;
  if (!(await checkAdminDbAvailable())) return;

  try {
    const batch = adminDb.batch();
    for (const staffUid of staffIds) {
      setNotificationInBatch(batch, staffUid, input);
    }
    await batch.commit();
  } catch (err) {
    console.warn('[NotificationService] notifyStaffUsers warning:', err);
  }
}

/**
 * Seller "new_bid" notification:
 * - At most 1 new-bid notification per auction per 30 seconds.
 * - Repeated bids from the same bidder on the same vehicle merge into a single doc
 *   (`bid_${vehicleId}_${bidderId}`) with count & latest ₹ amount.
 */
export function canEmitSellerBidNotification(vehicleId: string, now = Date.now()): boolean {
  const vid = String(vehicleId || '').trim();
  if (!vid) return false;
  const lastAt = lastBidNotifByVehicle.get(vid) || 0;
  if (now - lastAt < BID_NOTIF_THROTTLE_MS) {
    return false;
  }
  lastBidNotifByVehicle.set(vid, now);
  return true;
}

export async function notifySellerBidMerged(params: {
  sellerId: string;
  bidderId: string;
  bidderUsername: string;
  bidderAvatar?: string;
  vehicleId: string;
  vehicleTitle: string;
  vehicleImage?: string;
  amount: number;
  now?: number;
  bypassThrottle?: boolean;
}): Promise<boolean> {
  const now = Number(params.now || Date.now());
  if (!params.sellerId || !params.bidderId || !params.vehicleId || params.sellerId === params.bidderId) {
    return false;
  }
  if (!params.bypassThrottle && !canEmitSellerBidNotification(params.vehicleId, now)) {
    return false;
  }
  if (!(await checkAdminDbAvailable())) return false;

  const docId = `bid_${params.vehicleId}_${params.bidderId}`;
  const ref = getUserNotificationCollection(params.sellerId).doc(docId);

  try {
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prevCount = snap.exists ? Math.max(1, Number(snap.data()?.count || 1)) : 0;
      const nextCount = prevCount + 1;
      const amountDisplay = Number(params.amount || 0).toLocaleString('en-IN');
      const countLabel = nextCount > 1 ? ` (${nextCount} bids)` : '';

      tx.set(
        ref,
        buildNotificationDocData(params.sellerId, {
          type: 'new_bid',
          title: 'New Bid on Your Auction',
          message: `@${params.bidderUsername} bid ₹${amountDisplay} on ${params.vehicleTitle}${countLabel}`,
          createdAt: now,
          link: `vehicle_${params.vehicleId}`,
          actorId: params.bidderId,
          actorUsername: params.bidderUsername,
          actorAvatar: params.bidderAvatar || '',
          vehicleId: params.vehicleId,
          vehicleTitle: params.vehicleTitle,
          vehicleImage: params.vehicleImage || '',
          amount: Number(params.amount || 0),
          count: nextCount,
          severity: 'info',
        }),
        { merge: true }
      );
    });
    return true;
  } catch (err) {
    console.warn('[NotificationService] notifySellerBidMerged warning:', err);
    return false;
  }
}

/**
 * Notify wishlisters and seller's subscribers when a scheduled auction starts live.
 */
export async function notifyAuctionStartedSubscribers(params: {
  vehicleId: string;
  vehicle: Record<string, any>;
  now?: number;
}): Promise<void> {
  const { vehicleId, vehicle } = params;
  const now = Number(params.now || Date.now());
  if (!vehicleId || !vehicle) return;
  if (!(await checkAdminDbAvailable())) return;

  try {
    const ownerId = String(vehicle.ownerId || '').trim();
    const vehicleTitle =
      `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim() || 'Vehicle Auction';
    const images = Array.isArray(vehicle.images) ? vehicle.images : [];
    const vehicleImage = String(images[Number(vehicle.coverImageIndex || 0)] || images[0] || '');

    const [wishSnap, ownerPubSnap] = await Promise.all([
      adminDb.collection('vehicles').doc(vehicleId).collection('wishlist').limit(100).get(),
      ownerId ? adminDb.collection('users').doc(ownerId).get() : Promise.resolve(null),
    ]);

    const ownerData = ownerPubSnap?.exists ? (ownerPubSnap.data() || {}) : {};
    const ownerUsername = String(ownerData.username || vehicle.ownerUsername || 'seller');
    const ownerAvatar = String(ownerData.avatarUrl || '');
    const followersIds: string[] = Array.isArray(ownerData.followersIds) ? ownerData.followersIds : [];

    const recipients = new Set<string>();
    for (const d of wishSnap.docs) {
      if (d.id && d.id !== ownerId) recipients.add(d.id);
    }
    for (const fId of followersIds.slice(0, 150)) {
      if (fId && fId !== ownerId) recipients.add(String(fId));
    }

    const ops: Array<{ uid: string; docId: string; input: ServerNotificationInput }> = [];

    if (ownerId) {
      ops.push({
        uid: ownerId,
        docId: `live_${vehicleId}`,
        input: {
          type: 'auction_live',
          title: 'Your Auction Is Live',
          message: `Your auction for ${vehicleTitle} is now live for bidding.`,
          createdAt: now,
          link: `vehicle_${vehicleId}`,
          vehicleId,
          vehicleTitle,
          vehicleImage,
          severity: 'success',
        },
      });
    }

    for (const targetUid of recipients) {
      ops.push({
        uid: targetUid,
        docId: `started_${vehicleId}`,
        input: {
          type: 'auction_started',
          title: 'Auction Started',
          message: `@${ownerUsername}'s ${vehicleTitle} is now live for bidding.`,
          createdAt: now,
          link: `vehicle_${vehicleId}`,
          actorId: ownerId || undefined,
          actorUsername: ownerUsername,
          actorAvatar: ownerAvatar,
          vehicleId,
          vehicleTitle,
          vehicleImage,
          severity: 'info',
        },
      });
    }

    const CHUNK = 400;
    for (let i = 0; i < ops.length; i += CHUNK) {
      const slice = ops.slice(i, i + CHUNK);
      const batch = adminDb.batch();
      for (const op of slice) {
        setNotificationInBatch(batch, op.uid, op.input, op.docId);
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn('[NotificationService] notifyAuctionStartedSubscribers warning:', err);
  }
}

let cleanupTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Deletes notifications older than 60 days across `notifications/{userId}/items`.
 * Also handles gracefully if a collectionGroup index isn't present in this Firebase project.
 */
export async function cleanupExpiredNotifications(batchLimit = 200): Promise<number> {
  if (!(await checkAdminDbAvailable())) return 0;
  const now = Date.now();
  const cutoff = now - NOTIFICATION_TTL_MS;
  let totalDeleted = 0;

  try {
    const expiredSnap = await adminDb
      .collectionGroup('items')
      .where('expiresAt', '<=', now)
      .limit(batchLimit)
      .get();

    if (!expiredSnap.empty) {
      const batch = adminDb.batch();
      for (const docSnap of expiredSnap.docs) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
      totalDeleted += expiredSnap.size;
    }

    // Legacy root notifications cleanup (> 60 days)
    const legacySnap = await adminDb
      .collection('notifications')
      .where('createdAt', '<=', cutoff)
      .limit(100)
      .get()
      .catch(() => null);

    if (legacySnap && !legacySnap.empty) {
      const batch = adminDb.batch();
      for (const d of legacySnap.docs) {
        if (!d.data()?.userId && !d.data()?.createdAt) continue;
        batch.delete(d.ref);
      }
      await batch.commit();
      totalDeleted += legacySnap.size;
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (!msg.includes('FAILED_PRECONDITION') && !msg.includes('index')) {
      console.warn('[NotificationService] cleanupExpiredNotifications warning:', msg);
    }
  }

  return totalDeleted;
}

/**
 * Opportunistic per-user cleanup for >60d notifications (works without collectionGroup indexes).
 */
export async function pruneExpiredUserNotifications(userId: string): Promise<void> {
  const uid = String(userId || '').trim();
  if (!uid || !(await checkAdminDbAvailable())) return;
  const cutoff = Date.now() - NOTIFICATION_TTL_MS;
  try {
    const oldSnap = await getUserNotificationCollection(uid)
      .where('createdAt', '<=', cutoff)
      .limit(50)
      .get();
    if (oldSnap.empty) return;
    const batch = adminDb.batch();
    for (const d of oldSnap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
  } catch {
    // Non-blocking
  }
}

export function startNotificationCleanupScheduler(): void {
  if (cleanupTimer) return;
  setTimeout(() => {
    void cleanupExpiredNotifications();
  }, 15_000);
  cleanupTimer = setInterval(() => {
    void cleanupExpiredNotifications();
  }, 12 * 60 * 60 * 1000);
}
