import crypto from 'crypto';
import type express from 'express';
import { adminDb, FieldValue, checkAdminDbAvailable, isAccountSuspended } from './firebaseAdmin';
import { serverState } from './serverState';
import { notifySellerBidMerged, setNotificationInBatch } from './notificationService';

export const MIN_BID_WALLET_BALANCE = 30;
export const ANTI_SNIPE_WINDOW_MS = 30 * 1000;
export const ANTI_SNIPE_EXTENSION_MS = 30 * 1000;
export const ANTI_SNIPE_MAX_EXTENSIONS = 10;
const BATCH_FLUSH_DELAY_MS = 1200;
const APP_CONFIG_TTL_MS = 30 * 1000;
const USER_CACHE_TTL_MS = 10 * 1000;
const REQUEST_DEDUP_TTL_MS = 2 * 60 * 1000;

export interface LiveBidderSnapshot {
  userId: string;
  username: string;
  fullName?: string;
  avatarUrl?: string;
  amount: number;
  timestamp: number;
  bidCount: number;
}

export interface LiveBidRecord {
  id: string;
  vehicleId: string;
  userId: string;
  username: string;
  amount: number;
  timestamp: number;
  type?: string;
}

interface PendingParticipantWrite {
  userId: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  highestBid: number;
  lastBidAt: number;
  bidCountDelta: number;
}

interface LiveAuctionState {
  vehicleId: string;
  ownerId: string;
  ownerUsername: string;
  year: number;
  make: string;
  model: string;
  images: string[];
  coverImageIndex: number;
  status: string;
  listingType: string;
  isDeleted: boolean;
  isBlacklisted: boolean;
  isRestricted: boolean;
  isConcluded: boolean;
  hasStartedLive: boolean;
  startTime: number | null;
  endTime: number | null;
  expiresAt: number | null;
  extensionCount: number;
  startingPrice: number;
  currentBid: number;
  lastBidAt: number;
  winningUserId: string | null;
  winningUsername: string | null;
  firstBidderId: string | null;
  firstBidderUsername: string | null;
  liveParticipants: Set<string>;
  bidUserIds: Set<string>;
  bidders: Map<string, LiveBidderSnapshot>;
  recentBids: LiveBidRecord[];
  hydratedAt: number;
  dirtyVehicleFields: boolean;
  pendingBids: LiveBidRecord[];
  pendingParticipants: Map<string, PendingParticipantWrite>;
  pendingNotifications: Array<Record<string, any>>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  isFlushing: boolean;
}

interface SseClientEntry {
  connId: string;
  viewerKey: string;
  res: express.Response;
}

export interface CachedAppConfig {
  minBidIncrement: number;
  requireKycForBidding: boolean;
  antiSnipingEnabled: boolean;
  fetchedAt: number;
}

interface CachedUserBidEligibility {
  uid: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  role: string;
  isVerified: boolean;
  commissionDebt: number;
  deposits: number;
  heldDeposits: number;
  availableBalance: number;
  suspended: boolean;
  fetchedAt: number;
}

export interface PlaceBidInput {
  vehicleId: string;
  uid: string;
  authName: string;
  authRole: string;
  amount: number;
  requestId?: string;
}

export interface PlaceBidResponse {
  statusCode: number;
  body: Record<string, any>;
  scheduleEntry?: Record<string, any>;
}

const liveAuctions = new Map<string, LiveAuctionState>();
const vehicleQueues = new Map<string, Promise<void>>();
const sseClients = new Map<string, Set<SseClientEntry>>();
const recentRequestIds = new Map<string, { expiresAt: number; statusCode: number; body: Record<string, any> }>();
const userBidCache = new Map<string, CachedUserBidEligibility>();

let cachedAppConfig: CachedAppConfig | null = null;
let onScheduleEntryUpdate: ((vehicleId: string, entry: Record<string, any>) => void) | null = null;

export function configureLiveAuctionEngine(opts: {
  onScheduleEntryUpdate?: (vehicleId: string, entry: Record<string, any>) => void;
}) {
  if (opts.onScheduleEntryUpdate) {
    onScheduleEntryUpdate = opts.onScheduleEntryUpdate;
  }
}

export function invalidateAppConfigCache() {
  cachedAppConfig = null;
}

export function invalidateUserBidCache(uid?: string | null) {
  if (!uid) return;
  userBidCache.delete(String(uid));
}

function toTimestampOrNull(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export async function getCachedAppConfig(forceRefresh = false): Promise<CachedAppConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedAppConfig && now - cachedAppConfig.fetchedAt < APP_CONFIG_TTL_MS) {
    return cachedAppConfig;
  }
  try {
    const snap = await adminDb.collection('settings').doc('app_config').get();
    const data = snap.exists ? (snap.data() || {}) : {};
    const parsed: CachedAppConfig = {
      minBidIncrement: Math.max(1, Math.round(Number(data.minBidIncrement) || 1)),
      requireKycForBidding: data.requireKycForBidding !== false,
      antiSnipingEnabled: data.antiSnipingEnabled === true,
      fetchedAt: Date.now()
    };
    cachedAppConfig = parsed;
    return parsed;
  } catch {
    if (cachedAppConfig) return cachedAppConfig;
    return {
      minBidIncrement: 1,
      requireKycForBidding: true,
      antiSnipingEnabled: false,
      fetchedAt: Date.now()
    };
  }
}

async function getCachedUserForBid(uid: string, forceRefresh = false): Promise<CachedUserBidEligibility | null> {
  const now = Date.now();
  const cached = userBidCache.get(uid);
  if (!forceRefresh && cached && now - cached.fetchedAt < USER_CACHE_TTL_MS) {
    return cached;
  }

  const [pubSnap, privSnap] = await Promise.all([
    adminDb.collection('users').doc(uid).get(),
    adminDb.collection('user_private').doc(uid).get()
  ]);

  if (!pubSnap.exists && !privSnap.exists) {
    userBidCache.delete(uid);
    return null;
  }

  const pubData = pubSnap.exists ? (pubSnap.data() || {}) : {};
  const privData = privSnap.exists ? (privSnap.data() || {}) : {};
  const {
    role: _privRole,
    isVerified: _privIsVerified,
    verificationStatus: _privVerificationStatus,
    hasStockInsightsAccess: _privHasStockInsightsAccess,
    stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
    ...safePrivData
  } = privData;

  const merged = { ...pubData, ...safePrivData } as Record<string, any>;
  const rawDeposits = privData.deposits !== undefined ? Number(privData.deposits) : Number(pubData.deposits || 0);
  const deposits = Number.isFinite(rawDeposits) ? rawDeposits : 0;
  const rawHeld = Number(privData.heldDeposits || 0);
  const heldDeposits = Number.isFinite(rawHeld) && rawHeld > 0 ? rawHeld : 0;
  const availableBalance = Math.max(0, deposits - heldDeposits);

  const entry: CachedUserBidEligibility = {
    uid,
    username: String(merged.username || 'member'),
    fullName: String(merged.fullName || merged.username || 'AutoBid Member'),
    avatarUrl: String(merged.avatarUrl || ''),
    role: String(pubData.role || 'user'),
    isVerified: Boolean(pubData.isVerified),
    commissionDebt: Math.max(0, Number(privData.commissionDebt || 0)),
    deposits,
    heldDeposits,
    availableBalance,
    suspended: isAccountSuspended(merged),
    fetchedAt: Date.now()
  };

  userBidCache.set(uid, entry);
  return entry;
}

function enqueueVehicleTask<T>(vehicleId: string, fn: () => Promise<T>): Promise<T> {
  const vid = String(vehicleId);
  const prev = vehicleQueues.get(vid) || Promise.resolve();
  const resultPromise = prev.catch(() => undefined).then(fn);
  const tailPromise = resultPromise.then(
    () => undefined,
    () => undefined
  );
  vehicleQueues.set(vid, tailPromise);
  void tailPromise.then(() => {
    if (vehicleQueues.get(vid) === tailPromise) {
      vehicleQueues.delete(vid);
    }
  });
  return resultPromise;
}

function pruneRequestDedupCache(now: number) {
  if (recentRequestIds.size < 500) return;
  for (const [k, v] of recentRequestIds.entries()) {
    if (v.expiresAt <= now) {
      recentRequestIds.delete(k);
    }
  }
}

export function getActiveViewerCount(vehicleId: string): number {
  const set = sseClients.get(String(vehicleId));
  if (!set || set.size === 0) return 0;
  const distinctKeys = new Set<string>();
  for (const entry of set) {
    distinctKeys.add(entry.viewerKey);
  }
  return distinctKeys.size;
}

function buildSortedBidders(state: LiveAuctionState): LiveBidderSnapshot[] {
  const list = Array.from(state.bidders.values());
  list.sort((a, b) => {
    if (b.amount !== a.amount) return b.amount - a.amount;
    if (state.winningUserId) {
      if (a.userId === state.winningUserId && b.userId !== state.winningUserId) return -1;
      if (b.userId === state.winningUserId && a.userId !== state.winningUserId) return 1;
    }
    return a.timestamp - b.timestamp;
  });
  return list;
}

async function resolveMissingBidderProfiles(bidders: Map<string, LiveBidderSnapshot>) {
  const missingUids: string[] = [];
  for (const [uid, b] of bidders.entries()) {
    if (!b.avatarUrl || b.username === 'member') {
      const memUser = (serverState.users as Record<string, any>)?.[uid];
      if (memUser) {
        if (!b.avatarUrl && memUser.avatarUrl) b.avatarUrl = String(memUser.avatarUrl);
        if (!b.fullName && memUser.fullName) b.fullName = String(memUser.fullName);
        if (b.username === 'member' && memUser.username) b.username = String(memUser.username);
      }
      if (!b.avatarUrl) {
        missingUids.push(uid);
      }
    }
  }

  if (missingUids.length === 0) return;
  try {
    const refs = missingUids.slice(0, 50).map((uid) => adminDb.collection('users').doc(uid));
    const snaps = await adminDb.getAll(...refs);
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const d = snap.data() || {};
      const existing = bidders.get(snap.id);
      if (!existing) continue;
      if (d.avatarUrl) existing.avatarUrl = String(d.avatarUrl);
      if (d.fullName) existing.fullName = String(d.fullName);
      if (d.username) existing.username = String(d.username);
    }
  } catch {
    // Non-blocking enrichment failure
  }
}

async function hydrateAuctionState(vehicleId: string, forceMetaRefresh = false): Promise<LiveAuctionState | null> {
  const vid = String(vehicleId || '').trim();
  if (!vid) return null;

  const existing = liveAuctions.get(vid);
  const now = Date.now();
  if (existing && (!forceMetaRefresh || existing.dirtyVehicleFields || now - existing.hydratedAt < 20_000)) {
    return existing;
  }

  if (!(await checkAdminDbAvailable())) {
    return existing || null;
  }

  const vRef = adminDb.collection('vehicles').doc(vid);
  if (existing && forceMetaRefresh && !existing.dirtyVehicleFields) {
    const vSnap = await vRef.get();
    if (!vSnap.exists) {
      liveAuctions.delete(vid);
      return null;
    }
    const v = vSnap.data() || {};
    existing.status = String(v.status || existing.status);
    existing.listingType = String(v.listingType || (v.status === 'Direct Sale' ? 'direct' : 'auction'));
    existing.isDeleted = Boolean(v.isDeleted);
    existing.isBlacklisted = Boolean(v.isBlacklisted || v.status === 'Blacklisted');
    existing.isRestricted = Boolean(v.isRestricted);
    existing.isConcluded = Boolean(v.isConcluded || v.status === 'Sold' || v.status === 'Ended');
    existing.hasStartedLive = Boolean(v.hasStartedLive || v.status === 'Live Auction');
    existing.startTime = toTimestampOrNull(v.startTime);
    existing.endTime = toTimestampOrNull(v.endTime);
    existing.expiresAt = toTimestampOrNull(v.expiresAt);
    existing.extensionCount = Math.max(existing.extensionCount, Number(v.extensionCount || 0));
    const dbCurrent = Number(v.currentBid || v.startingPrice || 0);
    if (dbCurrent >= existing.currentBid) {
      existing.currentBid = dbCurrent;
      existing.winningUserId = v.winningUserId || v.winningBidderId || existing.winningUserId;
      existing.winningUsername = v.winningUsername || existing.winningUsername;
      existing.lastBidAt = Number(v.lastBidAt || existing.lastBidAt);
    }
    existing.hydratedAt = Date.now();
    return existing;
  }

  const [vSnap, bidsSnap, partsSnap] = await Promise.all([
    vRef.get(),
    adminDb.collection('bids').where('vehicleId', '==', vid).limit(100).get().catch(() => null),
    vRef.collection('participants').limit(100).get().catch(() => null)
  ]);

  if (!vSnap.exists) {
    return null;
  }

  const v = vSnap.data() || {};
  const biddersMap = new Map<string, LiveBidderSnapshot>();

  if (partsSnap) {
    for (const d of partsSnap.docs) {
      const p = d.data() || {};
      const pUid = String(p.userId || d.id || '').trim();
      if (!pUid || p.isPreBid) continue;
      biddersMap.set(pUid, {
        userId: pUid,
        username: String(p.username || 'member'),
        fullName: p.fullName ? String(p.fullName) : undefined,
        avatarUrl: p.avatarUrl ? String(p.avatarUrl) : undefined,
        amount: Number(p.highestBid || 0),
        timestamp: Number(p.lastBidAt || 0),
        bidCount: Math.max(1, Number(p.bidCount || 1))
      });
    }
  }

  const recentBids: LiveBidRecord[] = [];
  if (bidsSnap) {
    for (const d of bidsSnap.docs) {
      const b = d.data() || {};
      const bUid = String(b.userId || b.bidderId || '').trim();
      const bUname = String(b.username || b.bidderUsername || 'member');
      const bAmt = Number(b.amount || 0);
      const bTs = Number(b.timestamp || 0);
      recentBids.push({
        id: d.id || String(b.id || ''),
        vehicleId: vid,
        userId: bUid,
        username: bUname,
        amount: bAmt,
        timestamp: bTs,
        type: b.type ? String(b.type) : undefined
      });
      if (bUid) {
        const prev = biddersMap.get(bUid);
        if (!prev || bAmt > prev.amount || (bAmt === prev.amount && bTs > prev.timestamp)) {
          biddersMap.set(bUid, {
            userId: bUid,
            username: bUname !== 'member' ? bUname : (prev?.username || 'member'),
            fullName: prev?.fullName,
            avatarUrl: prev?.avatarUrl,
            amount: Math.max(bAmt, prev?.amount || 0),
            timestamp: bAmt >= (prev?.amount || 0) ? bTs : (prev?.timestamp || bTs),
            bidCount: Math.max(prev?.bidCount || 0, 1)
          });
        }
      }
    }
  }

  recentBids.sort((a, b) => (a.timestamp - b.timestamp) || (a.amount - b.amount));

  const isCompromised = Boolean(v.isCompromised || v.dealStatus === 'cancelled_mutual');
  const winningUserId = isCompromised
    ? null
    : v.winningUserId || v.winningBidderId
    ? String(v.winningUserId || v.winningBidderId)
    : null;
  const winningUsername = isCompromised ? null : v.winningUsername ? String(v.winningUsername) : null;
  const startingPrice = Number(v.startingPrice || 0);
  const currentBid = Number(v.currentBid || startingPrice || 0);

  if (winningUserId && currentBid > 0) {
    const existingWinner = biddersMap.get(winningUserId);
    if (!existingWinner || currentBid > existingWinner.amount) {
      biddersMap.set(winningUserId, {
        userId: winningUserId,
        username: winningUsername || existingWinner?.username || 'member',
        fullName: existingWinner?.fullName,
        avatarUrl: existingWinner?.avatarUrl,
        amount: currentBid,
        timestamp: Number(v.lastBidAt || v.startTime || Date.now()),
        bidCount: Math.max(existingWinner?.bidCount || 1, 1)
      });
    }
  }

  await resolveMissingBidderProfiles(biddersMap);

  const liveParticipantsSet = new Set<string>(
    Array.isArray(v.liveParticipants) ? v.liveParticipants.map((x: any) => String(x)).filter(Boolean) : []
  );
  for (const uidKey of biddersMap.keys()) {
    liveParticipantsSet.add(uidKey);
  }

  const bidUserIdsSet = new Set<string>(
    Array.isArray(v.bidUserIds) ? v.bidUserIds.map((x: any) => String(x)).filter(Boolean) : []
  );
  for (const uidKey of biddersMap.keys()) {
    bidUserIdsSet.add(uidKey);
  }

  const state: LiveAuctionState = {
    vehicleId: vid,
    ownerId: String(v.ownerId || ''),
    ownerUsername: String(v.ownerUsername || ''),
    year: Number(v.year || 0),
    make: String(v.make || ''),
    model: String(v.model || ''),
    images: Array.isArray(v.images) ? v.images : [],
    coverImageIndex: Number(v.coverImageIndex || 0),
    status: String(v.status || 'Live Auction'),
    listingType: String(v.listingType || (v.status === 'Direct Sale' ? 'direct' : 'auction')),
    isDeleted: Boolean(v.isDeleted),
    isBlacklisted: Boolean(v.isBlacklisted || v.status === 'Blacklisted'),
    isRestricted: Boolean(v.isRestricted),
    isConcluded: Boolean(v.isConcluded || v.status === 'Sold' || v.status === 'Ended'),
    hasStartedLive: Boolean(v.hasStartedLive || v.status === 'Live Auction'),
    startTime: toTimestampOrNull(v.startTime),
    endTime: toTimestampOrNull(v.endTime),
    expiresAt: toTimestampOrNull(v.expiresAt),
    extensionCount: Math.max(0, Number(v.extensionCount || 0)),
    startingPrice,
    currentBid,
    lastBidAt: Number(v.lastBidAt || 0),
    winningUserId,
    winningUsername,
    firstBidderId: v.firstBidderId ? String(v.firstBidderId) : null,
    firstBidderUsername: v.firstBidderUsername ? String(v.firstBidderUsername) : null,
    liveParticipants: liveParticipantsSet,
    bidUserIds: bidUserIdsSet,
    bidders: biddersMap,
    recentBids: recentBids.slice(-100),
    hydratedAt: Date.now(),
    dirtyVehicleFields: false,
    pendingBids: [],
    pendingParticipants: new Map(),
    pendingNotifications: [],
    flushTimer: null,
    isFlushing: false
  };

  liveAuctions.set(vid, state);
  return state;
}

function sendSseEvent(res: express.Response, event: string, payload: Record<string, any>) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // Closed connection will be cleaned up by close handler
  }
}

function broadcastToAuctionViewers(vehicleId: string, event: string, payload: Record<string, any>) {
  const set = sseClients.get(String(vehicleId));
  if (!set || set.size === 0) return;
  for (const client of Array.from(set)) {
    if (client.res.writableEnded || client.res.destroyed) {
      set.delete(client);
      continue;
    }
    sendSseEvent(client.res, event, payload);
  }
  if (set.size === 0) {
    sseClients.delete(String(vehicleId));
  }
}

export function buildAuctionSnapshotPayload(state: LiveAuctionState, config: CachedAppConfig): Record<string, any> {
  const bidders = buildSortedBidders(state);
  return {
    vehicleId: state.vehicleId,
    serverNow: Date.now(),
    currentBid: state.currentBid,
    startingPrice: state.startingPrice,
    startTime: state.startTime,
    endTime: state.endTime,
    status: state.status,
    listingType: state.listingType,
    isConcluded: state.isConcluded,
    isRestricted: state.isRestricted,
    isBlacklisted: state.isBlacklisted,
    winningUserId: state.winningUserId,
    winningUsername: state.winningUsername,
    firstBidderId: state.firstBidderId,
    firstBidderUsername: state.firstBidderUsername,
    lastBidAt: state.lastBidAt || undefined,
    extensionCount: state.extensionCount,
    antiSnipingEnabled: config.antiSnipingEnabled,
    minBidIncrement: config.minBidIncrement,
    participantCount: Math.max(bidders.length, state.liveParticipants.size),
    activeViewers: getActiveViewerCount(state.vehicleId),
    bidders,
    recentBids: state.recentBids
  };
}

export async function subscribeAuctionSseStream(req: express.Request, res: express.Response) {
  const vehicleId = String(req.params.vehicleId || '').trim();
  if (!vehicleId) {
    res.status(400).json({ success: false, error: 'vehicleId is required.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const connId = crypto.randomUUID();
  const rawViewerId = String(req.query.viewerId || '').trim();
  const viewerKey = rawViewerId ? rawViewerId.slice(0, 80) : connId;

  let set = sseClients.get(vehicleId);
  if (!set) {
    set = new Set();
    sseClients.set(vehicleId, set);
  }
  const clientEntry: SseClientEntry = { connId, viewerKey, res };
  set.add(clientEntry);

  const heartbeatTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeatTimer);
      return;
    }
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeatTimer);
    }
  }, 20_000);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeatTimer);
    const currentSet = sseClients.get(vehicleId);
    if (currentSet) {
      currentSet.delete(clientEntry);
      if (currentSet.size === 0) {
        sseClients.delete(vehicleId);
      } else {
        broadcastToAuctionViewers(vehicleId, 'presence', {
          vehicleId,
          activeViewers: getActiveViewerCount(vehicleId),
          serverNow: Date.now()
        });
      }
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);

  try {
    const [state, config] = await Promise.all([
      enqueueVehicleTask(vehicleId, () => hydrateAuctionState(vehicleId, true)),
      getCachedAppConfig()
    ]);

    if (closed) return;

    if (!state) {
      sendSseEvent(res, 'error_notice', { vehicleId, error: 'Vehicle not found.' });
      cleanup();
      res.end();
      return;
    }

    sendSseEvent(res, 'snapshot', buildAuctionSnapshotPayload(state, config));

    // Notify other connected viewers of updated active viewer count
    const activeViewers = getActiveViewerCount(vehicleId);
    const currentSet = sseClients.get(vehicleId);
    if (currentSet) {
      for (const other of currentSet) {
        if (other.connId !== connId) {
          sendSseEvent(other.res, 'presence', {
            vehicleId,
            activeViewers,
            serverNow: Date.now()
          });
        }
      }
    }
  } catch (err: any) {
    if (!closed) {
      sendSseEvent(res, 'error_notice', {
        vehicleId,
        error: err?.message || 'Unable to stream live auction state.'
      });
    }
  }
}

async function flushStateNow(state: LiveAuctionState): Promise<void> {
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = null;
  }

  const hasWork =
    state.dirtyVehicleFields ||
    state.pendingBids.length > 0 ||
    state.pendingParticipants.size > 0 ||
    state.pendingNotifications.length > 0;

  if (!hasWork || state.isFlushing) return;
  if (!(await checkAdminDbAvailable())) return;

  state.isFlushing = true;

  // Snapshot and drain queues cleanly so concurrent tasks can accumulate next batch
  const dirtyVehicle = state.dirtyVehicleFields;
  const vehicleSnapshot = dirtyVehicle
    ? {
        currentBid: state.currentBid,
        userBidStatus: 'winning',
        winningUserId: state.winningUserId,
        winningUsername: state.winningUsername,
        winningBidderId: state.winningUserId,
        lastBidAt: state.lastBidAt,
        endTime: state.endTime,
        expiresAt: state.expiresAt ?? state.endTime,
        extensionCount: state.extensionCount,
        liveParticipants: Array.from(state.liveParticipants),
        bidUserIds: Array.from(state.bidUserIds)
      }
    : null;
  state.dirtyVehicleFields = false;

  const bidsBatch = state.pendingBids.splice(0, state.pendingBids.length);
  const participantsBatch = Array.from(state.pendingParticipants.values());
  state.pendingParticipants.clear();
  const notificationsBatch = state.pendingNotifications.splice(0, state.pendingNotifications.length);

  try {
    const vRef = adminDb.collection('vehicles').doc(state.vehicleId);
    const title = `${state.year || ''} ${state.make || ''} ${state.model || ''}`.trim() || 'Vehicle Auction';
    const vehicleImage = String(state.images?.[state.coverImageIndex || 0] || state.images?.[0] || '');

    type TaggedBatchOp = {
      kind: 'vehicle' | 'bid' | 'participantDoc' | 'notification';
      apply: (batch: FirebaseFirestore.WriteBatch) => void;
    };
    const ops: TaggedBatchOp[] = [];

    if (vehicleSnapshot) {
      ops.push({
        kind: 'vehicle',
        apply: (batch) => {
          const updatePayload: Record<string, any> = {
            currentBid: vehicleSnapshot.currentBid,
            userBidStatus: vehicleSnapshot.userBidStatus,
            winningUserId: vehicleSnapshot.winningUserId,
            winningUsername: vehicleSnapshot.winningUsername,
            winningBidderId: vehicleSnapshot.winningBidderId,
            lastBidAt: vehicleSnapshot.lastBidAt,
            extensionCount: vehicleSnapshot.extensionCount
          };
          if (vehicleSnapshot.endTime) {
            updatePayload.endTime = vehicleSnapshot.endTime;
            updatePayload.expiresAt = vehicleSnapshot.expiresAt;
          }
          if (vehicleSnapshot.liveParticipants.length > 0) {
            updatePayload.liveParticipants = FieldValue.arrayUnion(...vehicleSnapshot.liveParticipants);
          }
          if (vehicleSnapshot.bidUserIds.length > 0) {
            updatePayload.bidUserIds = FieldValue.arrayUnion(...vehicleSnapshot.bidUserIds);
          }
          batch.update(vRef, updatePayload);
        }
      });
    }

    for (const bid of bidsBatch) {
      ops.push({
        kind: 'bid',
        apply: (batch) => {
          const bidRef = adminDb.collection('bids').doc(bid.id);
          batch.set(bidRef, {
            id: bid.id,
            vehicleId: bid.vehicleId,
            userId: bid.userId,
            username: bid.username,
            amount: bid.amount,
            timestamp: bid.timestamp
          });
        }
      });
    }

    for (const p of participantsBatch) {
      ops.push({
        kind: 'participantDoc',
        apply: (batch) => {
          const vPartRef = vRef.collection('participants').doc(p.userId);
          batch.set(
            vPartRef,
            {
              userId: p.userId,
              username: p.username,
              fullName: p.fullName,
              avatarUrl: p.avatarUrl,
              highestBid: p.highestBid,
              lastBidAt: p.lastBidAt,
              bidCount: FieldValue.increment(p.bidCountDelta),
              isPreBid: false
            },
            { merge: true }
          );
        }
      });
      ops.push({
        kind: 'participantDoc',
        apply: (batch) => {
          const uPartRef = adminDb.collection('users').doc(p.userId).collection('participations').doc(state.vehicleId);
          batch.set(
            uPartRef,
            {
              vehicleId: state.vehicleId,
              userId: p.userId,
              highestBid: p.highestBid,
              lastBidAt: p.lastBidAt,
              bidCount: FieldValue.increment(p.bidCountDelta),
              vehicleTitle: title,
              vehicleImage,
              listingType: String(state.listingType || 'auction'),
              endTime: Number(state.endTime || 0),
              status: String(state.status || 'Live Auction'),
              isPreBid: false
            },
            { merge: true }
          );
        }
      });
    }

    for (const notif of notificationsBatch) {
      if (!notif?.userId) continue;
      ops.push({
        kind: 'notification',
        apply: (batch) => {
          const { docId, userId, ...rest } = notif;
          setNotificationInBatch(batch, String(userId), rest as any, docId ? String(docId) : undefined);
        }
      });
    }

    const CHUNK_SIZE = 420;
    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
      const chunk = ops.slice(i, i + CHUNK_SIZE);
      const batch = adminDb.batch();
      let bidsCount = 0;
      let participantDocsCount = 0;
      let notificationsCount = 0;
      let vehicleUpdateCount = 0;
      for (const op of chunk) {
        op.apply(batch);
        if (op.kind === 'bid') bidsCount++;
        else if (op.kind === 'participantDoc') participantDocsCount++;
        else if (op.kind === 'notification') notificationsCount++;
        else if (op.kind === 'vehicle') vehicleUpdateCount++;
      }
      await batch.commit();
      console.log(
        `[WRITES] ${state.vehicleId}, bids=${bidsCount}, participantDocs=${participantDocsCount}, notifications=${notificationsCount}, vehicleUpdate=${vehicleUpdateCount}, totalOps=${chunk.length}`
      );
    }
  } catch (err) {
    // Re-queue unsaved mutations so no accepted bid is lost
    if (dirtyVehicle) state.dirtyVehicleFields = true;
    if (bidsBatch.length > 0) state.pendingBids.unshift(...bidsBatch);
    for (const p of participantsBatch) {
      const existingP = state.pendingParticipants.get(p.userId);
      if (existingP) {
        existingP.highestBid = Math.max(existingP.highestBid, p.highestBid);
        existingP.lastBidAt = Math.max(existingP.lastBidAt, p.lastBidAt);
        existingP.bidCountDelta += p.bidCountDelta;
      } else {
        state.pendingParticipants.set(p.userId, p);
      }
    }
    if (notificationsBatch.length > 0) state.pendingNotifications.unshift(...notificationsBatch);
    console.warn(`[LiveAuctionEngine] Batch flush warning for ${state.vehicleId}:`, err);
  } finally {
    state.isFlushing = false;
    const stillDirty =
      state.dirtyVehicleFields ||
      state.pendingBids.length > 0 ||
      state.pendingParticipants.size > 0 ||
      state.pendingNotifications.length > 0;
    if (stillDirty) {
      scheduleStateFlush(state);
    }
  }
}

function scheduleStateFlush(state: LiveAuctionState) {
  if (state.flushTimer) return;
  state.flushTimer = setTimeout(() => {
    state.flushTimer = null;
    void enqueueVehicleTask(state.vehicleId, () => flushStateNow(state));
  }, BATCH_FLUSH_DELAY_MS);
}

export async function flushAuctionImmediately(vehicleId: string): Promise<void> {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;
  await enqueueVehicleTask(vid, async () => {
    const state = liveAuctions.get(vid);
    if (!state) return;
    await flushStateNow(state);
  });
}

export async function flushAllPendingAuctions(): Promise<void> {
  const ids = Array.from(liveAuctions.keys());
  await Promise.all(ids.map((id) => flushAuctionImmediately(id)));
}

export async function syncLiveAuctionFromDb(vehicleId: string): Promise<void> {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;
  await enqueueVehicleTask(vid, async () => {
    const existing = liveAuctions.get(vid);
    if (existing) {
      await flushStateNow(existing);
    }
    const state = await hydrateAuctionState(vid, true);
    if (!state) return;
    const config = await getCachedAppConfig();
    broadcastToAuctionViewers(vid, 'snapshot', buildAuctionSnapshotPayload(state, config));
  });
}

export function notifyAuctionConcluded(
  vehicleId: string,
  details: {
    status: string;
    finalPrice?: number;
    winningUserId?: string | null;
    winningUsername?: string | null;
  }
) {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;
  const state = liveAuctions.get(vid);
  if (state) {
    state.status = details.status;
    state.isConcluded = true;
    if (typeof details.finalPrice === 'number' && details.finalPrice > 0) {
      state.currentBid = details.finalPrice;
    }
    if (details.winningUserId !== undefined) state.winningUserId = details.winningUserId;
    if (details.winningUsername !== undefined) state.winningUsername = details.winningUsername;
  }

  broadcastToAuctionViewers(vid, 'auction_ended', {
    vehicleId: vid,
    status: details.status,
    isConcluded: true,
    finalSoldPrice: details.finalPrice ?? state?.currentBid ?? 0,
    currentBid: details.finalPrice ?? state?.currentBid ?? 0,
    winningUserId: details.winningUserId ?? state?.winningUserId ?? null,
    winningUsername: details.winningUsername ?? state?.winningUsername ?? null,
    serverNow: Date.now()
  });
}

export async function resetCompromisedAuctionMemory(
  vehicleId: string,
  compromisedAt: number = Date.now()
): Promise<void> {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;

  await enqueueVehicleTask(vid, async () => {
    const state = liveAuctions.get(vid);
    if (state) {
      if (state.flushTimer) {
        clearTimeout(state.flushTimer);
        state.flushTimer = null;
      }
      state.status = 'Ended';
      state.isConcluded = true;
      state.winningUserId = null;
      state.winningUsername = null;
      state.dirtyVehicleFields = false;
      state.pendingBids = [];
      state.pendingParticipants.clear();
      state.pendingNotifications = [];
    }

    broadcastToAuctionViewers(vid, 'auction_ended', {
      vehicleId: vid,
      status: 'Ended',
      isConcluded: true,
      isCompromised: true,
      dealStatus: 'cancelled_mutual',
      compromisedAt,
      currentBid: state?.currentBid ?? 0,
      winningUserId: null,
      winningUsername: null,
      finalSoldPrice: null,
      serverNow: Date.now(),
    });

    liveAuctions.delete(vid);
  });
}

export async function removeLiveAuctionFromMemory(vehicleId: string): Promise<void> {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;

  await enqueueVehicleTask(vid, async () => {
    const state = liveAuctions.get(vid);
    if (state) {
      if (state.flushTimer) {
        clearTimeout(state.flushTimer);
        state.flushTimer = null;
      }
      state.isDeleted = true;
      state.isConcluded = true;
      state.dirtyVehicleFields = false;
      state.pendingBids = [];
      state.pendingParticipants.clear();
      state.pendingNotifications = [];
      liveAuctions.delete(vid);
    }

    const clients = sseClients.get(vid);
    if (clients && clients.size > 0) {
      broadcastToAuctionViewers(vid, 'vehicle_deleted', {
        vehicleId: vid,
        deleted: true,
        serverNow: Date.now(),
      });
      for (const client of Array.from(clients)) {
        try {
          client.res.end();
        } catch {}
      }
      sseClients.delete(vid);
    }
  });
}

export function patchLiveAuctionScheduleInMemory(
  vehicleId: string,
  data: Record<string, any>
): void {
  const vid = String(vehicleId || '').trim();
  if (!vid) return;
  const state = liveAuctions.get(vid);
  if (!state) return;

  if (data.status !== undefined) state.status = String(data.status || '');
  if (data.listingType !== undefined) {
    state.listingType = String(data.listingType || (state.status === 'Direct Sale' ? 'direct' : 'auction'));
  }
  if (data.hasStartedLive !== undefined) state.hasStartedLive = Boolean(data.hasStartedLive);
  if (data.status === 'Live Auction') state.hasStartedLive = true;
  if (data.startTime !== undefined) state.startTime = toTimestampOrNull(data.startTime);
  if (data.endTime !== undefined) state.endTime = toTimestampOrNull(data.endTime);
  if (data.expiresAt !== undefined) state.expiresAt = toTimestampOrNull(data.expiresAt);
  if (data.isRestricted !== undefined) state.isRestricted = Boolean(data.isRestricted);
  if (data.isBlacklisted !== undefined) state.isBlacklisted = Boolean(data.isBlacklisted);
  if (data.isDeleted !== undefined) state.isDeleted = Boolean(data.isDeleted);
  if (data.isConcluded !== undefined) state.isConcluded = Boolean(data.isConcluded);
  if (typeof data.startingPrice === 'number' && data.startingPrice > 0) {
    state.startingPrice = data.startingPrice;
    if (state.bidders.size === 0 && !state.winningUserId) {
      state.currentBid = data.startingPrice;
    }
  }

  const clients = sseClients.get(vid);
  if (clients && clients.size > 0) {
    void getCachedAppConfig().then((config) => {
      broadcastToAuctionViewers(vid, 'snapshot', buildAuctionSnapshotPayload(state, config));
    }).catch(() => {});
  }
}

export async function processQueuedLiveBid(input: PlaceBidInput): Promise<PlaceBidResponse> {
  const vehicleId = String(input.vehicleId || '').trim();
  const uid = String(input.uid || '').trim();
  const bidAmount = Number(input.amount);
  const requestId = input.requestId ? String(input.requestId).trim().slice(0, 128) : '';

  if (!vehicleId || !Number.isInteger(bidAmount) || bidAmount <= 0 || bidAmount > 500000000) {
    return {
      statusCode: 400,
      body: { success: false, error: 'Valid integer bid amount (₹1 to ₹50,00,00,000) is required.' }
    };
  }

  const nowCheck = Date.now();
  pruneRequestDedupCache(nowCheck);
  const dedupKey = requestId ? `${vehicleId}:${uid}:${requestId}` : '';
  if (dedupKey) {
    const cachedResp = recentRequestIds.get(dedupKey);
    if (cachedResp && cachedResp.expiresAt > nowCheck) {
      return {
        statusCode: cachedResp.statusCode,
        body: { ...cachedResp.body, deduplicated: true }
      };
    }
  }

  // Load config + user eligibility before entering the per-vehicle critical section
  const [config, initialUser] = await Promise.all([
    getCachedAppConfig(),
    getCachedUserForBid(uid, false)
  ]);

  let user = initialUser;
  if (!user) {
    return { statusCode: 400, body: { success: false, error: 'User account not found.' } };
  }

  // If cached balance appears below ₹30, force a fresh wallet read in case user just topped up
  if (user.availableBalance < MIN_BID_WALLET_BALANCE) {
    user = (await getCachedUserForBid(uid, true)) || user;
  }

  if (user.suspended) {
    return { statusCode: 400, body: { success: false, error: 'Your account is currently suspended from bidding.' } };
  }
  if (user.commissionDebt > 0) {
    return {
      statusCode: 400,
      body: {
        success: false,
        error: `Please clear your unpaid seller commission balance of ₹${Number(user.commissionDebt).toLocaleString()} before placing bids.`
      }
    };
  }
  if (config.requireKycForBidding && !user.isVerified && input.authRole !== 'admin' && user.role !== 'admin') {
    return {
      statusCode: 403,
      body: { success: false, code: 'KYC_REQUIRED', error: 'Identity verification is required before bidding.' }
    };
  }
  if (user.availableBalance < MIN_BID_WALLET_BALANCE) {
    return {
      statusCode: 400,
      body: {
        success: false,
        code: 'INSUFFICIENT_WALLET_MIN_30',
        minBalanceRequired: MIN_BID_WALLET_BALANCE,
        availableBalance: user.availableBalance,
        error: 'Add at least ₹30 to your wallet to start bidding'
      }
    };
  }

  const finalUser = user;

  // Serialize per vehicleId — processed one at a time against live in-memory state
  const outcome = await enqueueVehicleTask<PlaceBidResponse>(vehicleId, async () => {
    if (dedupKey) {
      const insideDup = recentRequestIds.get(dedupKey);
      if (insideDup && insideDup.expiresAt > Date.now()) {
        return {
          statusCode: insideDup.statusCode,
          body: { ...insideDup.body, deduplicated: true }
        };
      }
    }

    const state = await hydrateAuctionState(vehicleId, false);
    if (!state) {
      return { statusCode: 404, body: { success: false, error: 'Vehicle not found.' } };
    }

    const now = Date.now();

    if (state.ownerId === uid) {
      return { statusCode: 400, body: { success: false, error: 'You cannot place bids on your own vehicle listing.' } };
    }
    if (state.isDeleted || state.isBlacklisted || state.isRestricted) {
      return { statusCode: 400, body: { success: false, error: 'This listing is not eligible for bidding.' } };
    }
    if (
      state.listingType === 'direct' ||
      state.status === 'Direct Sale' ||
      state.status === 'Sold' ||
      state.status === 'Ended' ||
      state.isConcluded
    ) {
      return { statusCode: 400, body: { success: false, error: 'This listing is not accepting auction bids.' } };
    }
    if (state.status === 'Pending Review') {
      return { statusCode: 400, body: { success: false, error: 'This listing is awaiting staff review before bidding opens.' } };
    }
    if (state.startTime && state.startTime > now) {
      return { statusCode: 400, body: { success: false, error: 'Auction has not started yet. Use pre-bid instead.' } };
    }
    if (state.endTime && state.endTime <= now) {
      return { statusCode: 400, body: { success: false, error: 'This auction has already ended.' } };
    }

    const minIncrement = Math.max(1, config.minBidIncrement);
    const currentBid = Number(state.currentBid) || 0;
    if (bidAmount < currentBid + minIncrement) {
      return {
        statusCode: 400,
        body: {
          success: false,
          error: `Bid must be at least ₹${(currentBid + minIncrement).toLocaleString()}.`,
          currentBid,
          minRequiredBid: currentBid + minIncrement
        }
      };
    }

    const referenceBase = Math.max(currentBid, Number(state.startingPrice) || 0, 100000);
    const maxAllowedBid = Math.min(500000000, Math.max(referenceBase * 5, currentBid + 5000000));
    if (bidAmount > maxAllowedBid) {
      return {
        statusCode: 400,
        body: {
          success: false,
          error: `Maximum single bid allowed right now is ₹${maxAllowedBid.toLocaleString()}.`
        }
      };
    }

    const prevWinningUserId = state.winningUserId;
    const username = finalUser.username || input.authName || 'member';
    const fullName = finalUser.fullName || username;
    const avatarUrl = finalUser.avatarUrl || '';

    // Optional Anti-Sniping (server clock only, off by default)
    let extended = false;
    if (
      config.antiSnipingEnabled === true &&
      state.endTime !== null &&
      state.endTime > now &&
      state.endTime - now <= ANTI_SNIPE_WINDOW_MS &&
      state.extensionCount < ANTI_SNIPE_MAX_EXTENSIONS
    ) {
      state.endTime = state.endTime + ANTI_SNIPE_EXTENSION_MS;
      state.expiresAt = state.endTime;
      state.extensionCount += 1;
      extended = true;
    }

    const bidId = adminDb.collection('bids').doc().id;
    const newBidRecord: LiveBidRecord = {
      id: bidId,
      vehicleId,
      userId: uid,
      username,
      amount: bidAmount,
      timestamp: now
    };

    state.currentBid = bidAmount;
    state.winningUserId = uid;
    state.winningUsername = username;
    state.lastBidAt = now;
    state.liveParticipants.add(uid);
    state.bidUserIds.add(uid);

    const prevBidder = state.bidders.get(uid);
    state.bidders.set(uid, {
      userId: uid,
      username,
      fullName,
      avatarUrl,
      amount: Math.max(bidAmount, prevBidder?.amount || 0),
      timestamp: now,
      bidCount: (prevBidder?.bidCount || 0) + 1
    });

    state.recentBids.push(newBidRecord);
    if (state.recentBids.length > 100) {
      state.recentBids = state.recentBids.slice(-100);
    }

    state.dirtyVehicleFields = true;
    state.pendingBids.push(newBidRecord);

    const pendingP = state.pendingParticipants.get(uid);
    if (pendingP) {
      pendingP.username = username;
      pendingP.fullName = fullName;
      pendingP.avatarUrl = avatarUrl;
      pendingP.highestBid = Math.max(pendingP.highestBid, bidAmount);
      pendingP.lastBidAt = now;
      pendingP.bidCountDelta += 1;
    } else {
      state.pendingParticipants.set(uid, {
        userId: uid,
        username,
        fullName,
        avatarUrl,
        highestBid: bidAmount,
        lastBidAt: now,
        bidCountDelta: 1
      });
    }

    const vehicleTitle = `${state.year || ''} ${state.make || ''} ${state.model || ''}`.trim() || 'Vehicle Auction';
    const vehicleImage = String(state.images?.[state.coverImageIndex || 0] || state.images?.[0] || '');

    if (prevWinningUserId && prevWinningUserId !== uid) {
      state.pendingNotifications.push({
        docId: `outbid_${vehicleId}_${prevWinningUserId}`,
        userId: prevWinningUserId,
        type: 'outbid',
        title: 'You Were Outbid',
        message: `@${username} outbid you with ₹${bidAmount.toLocaleString('en-IN')} on ${vehicleTitle}.`,
        createdAt: now,
        link: `vehicle_${vehicleId}`,
        actorId: uid,
        actorUsername: username,
        actorAvatar: avatarUrl,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        amount: bidAmount,
        severity: 'warning',
      });
    }

    if (prevWinningUserId !== uid) {
      state.pendingNotifications.push({
        docId: `highest_${vehicleId}_${uid}`,
        userId: uid,
        type: 'highest_bidder',
        title: 'You Are the Highest Bidder',
        message: `You lead ${vehicleTitle} with ₹${bidAmount.toLocaleString('en-IN')}.`,
        createdAt: now,
        link: `vehicle_${vehicleId}`,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        amount: bidAmount,
        severity: 'success',
      });
    }

    if (!prevBidder && state.ownerId && state.ownerId !== uid) {
      state.pendingNotifications.push({
        docId: `part_${vehicleId}_${uid}`,
        userId: state.ownerId,
        type: 'new_participant',
        title: 'New Auction Participant',
        message: `@${username} joined bidding on ${vehicleTitle}.`,
        createdAt: now,
        link: `vehicle_${vehicleId}`,
        actorId: uid,
        actorUsername: username,
        actorAvatar: avatarUrl,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        amount: bidAmount,
        severity: 'info',
      });
    }

    if (state.ownerId && state.ownerId !== uid) {
      void notifySellerBidMerged({
        sellerId: state.ownerId,
        bidderId: uid,
        bidderUsername: username,
        bidderAvatar: avatarUrl,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        amount: bidAmount,
        now,
      });
    }

    const scheduleEntry = {
      endTime: state.endTime,
      startTime: state.startTime,
      expiresAt: state.expiresAt,
      listingType: state.listingType,
      hasStartedLive: true,
      status: state.status
    };

    if (extended && onScheduleEntryUpdate) {
      onScheduleEntryUpdate(vehicleId, scheduleEntry);
    }

    scheduleStateFlush(state);

    const sortedBidders = buildSortedBidders(state);
    const activeViewers = getActiveViewerCount(vehicleId);
    const participantCount = Math.max(sortedBidders.length, state.liveParticipants.size);

    broadcastToAuctionViewers(vehicleId, 'bid_update', {
      vehicleId,
      serverNow: Date.now(),
      currentBid: state.currentBid,
      winningUserId: uid,
      winningUsername: username,
      lastBidAt: now,
      endTime: state.endTime,
      extensionCount: state.extensionCount,
      extended,
      antiSnipingEnabled: config.antiSnipingEnabled,
      minBidIncrement: config.minBidIncrement,
      participantCount,
      activeViewers,
      bidders: sortedBidders,
      newBid: newBidRecord
    });

    const responseBody: Record<string, any> = {
      success: true,
      bidId,
      requestId: requestId || undefined,
      currentBid: bidAmount,
      winningUserId: uid,
      winningUsername: username,
      lastBidAt: now,
      endTime: state.endTime || undefined,
      extensionCount: state.extensionCount,
      extended,
      minBidIncrement: config.minBidIncrement,
      participantCount,
      activeViewers,
      serverNow: Date.now()
    };

    if (dedupKey) {
      recentRequestIds.set(dedupKey, {
        expiresAt: Date.now() + REQUEST_DEDUP_TTL_MS,
        statusCode: 200,
        body: responseBody
      });
    }

    return {
      statusCode: 200,
      body: responseBody,
      scheduleEntry
    };
  });

  if (outcome.statusCode === 200 && outcome.scheduleEntry && onScheduleEntryUpdate) {
    onScheduleEntryUpdate(vehicleId, outcome.scheduleEntry);
  }

  return outcome;
}
