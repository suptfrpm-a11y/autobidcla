import crypto from 'crypto';
import { adminDb, FieldValue } from './firebaseAdmin';
import { setNotificationInTx } from './notificationService';

export const DEAL_FEE_RATE = 0.00047;
export const DEAL_FEE_WINDOW_MS = 48 * 60 * 60 * 1000;

export function calculateDealAssuranceFee(finalPrice: number): number {
  const safePrice = Number(finalPrice);
  if (!Number.isFinite(safePrice) || safePrice <= 0) return 0;
  return Math.round(safePrice * DEAL_FEE_RATE * 100) / 100;
}

export function roundCurrency2(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

export function normalizeIdDocValue(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

export function buildBlockedIdDocKey(docKind: 'pan' | 'national_id', normalizedValue: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${docKind}:${normalizedValue}`)
    .digest('hex')
    .slice(0, 32);
  return `${docKind}_${hash}`;
}

export function isDealProtected(deal: Record<string, any> | null | undefined): boolean {
  if (!deal) return false;
  return Boolean(deal.feePaid || deal.buyerFeePaid || deal.sellerFeePaid);
}

export function buildInitialDealRecord(params: {
  vehicleId: string;
  vehicle: Record<string, any>;
  buyerId: string;
  buyerUsername: string;
  sellerId: string;
  sellerUsername: string;
  finalPrice: number;
  now: number;
}) {
  const fee = calculateDealAssuranceFee(params.finalPrice);
  const title = `${params.vehicle.year || ''} ${params.vehicle.make || ''} ${params.vehicle.model || ''}`.trim() || 'Vehicle Auction';
  const images = Array.isArray(params.vehicle.images) ? params.vehicle.images : [];
  const coverIdx = Number(params.vehicle.coverImageIndex || 0);
  const vehicleImage = String(images[coverIdx] || images[0] || '');

  return {
    id: params.vehicleId,
    vehicleId: params.vehicleId,
    vehicleTitle: title,
    vehicleImage,
    buyerId: params.buyerId,
    buyerUsername: params.buyerUsername || 'Buyer',
    sellerId: params.sellerId,
    sellerUsername: params.sellerUsername || 'Seller',
    participantIds: [params.buyerId, params.sellerId],
    finalPrice: params.finalPrice,
    fee,
    feePaid: false,
    feePaidBy: null,
    feePaidByRole: null,
    feeAmountPaid: 0,
    buyerFeePaid: false,
    sellerFeePaid: false,
    buyerFeeAmountPaid: 0,
    sellerFeeAmountPaid: 0,
    buyerRefunded: false,
    sellerRefunded: false,
    status: 'awaiting_fees',
    createdAt: params.now,
    feeDeadlineAt: params.now + DEAL_FEE_WINDOW_MS,
    updatedAt: params.now,
    unprotectedRiskAckBy: {},
    acknowledgedContactWarningBuyer: false,
    acknowledgedContactWarningSeller: false,
  };
}

export function writeDealCreatedInTx(
  tx: FirebaseFirestore.Transaction,
  params: {
    vehicleId: string;
    vehicle: Record<string, any>;
    buyerId: string;
    buyerUsername: string;
    sellerId: string;
    sellerUsername: string;
    finalPrice: number;
    now: number;
    dealExists: boolean;
  }
): boolean {
  if (
    params.dealExists ||
    !params.buyerId ||
    !params.sellerId ||
    params.buyerId === params.sellerId ||
    !Number.isFinite(params.finalPrice) ||
    params.finalPrice <= 0
  ) {
    return false;
  }

  const dealRecord = buildInitialDealRecord(params);
  const dealRef = adminDb.collection('deals').doc(params.vehicleId);
  tx.set(dealRef, dealRecord);

  const feeDisplay = dealRecord.fee.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const feePrompt = `Either buyer or seller can pay ₹${feeDisplay} (0.047% of the final price) from wallet to protect this deal. AutoBid will keep this deal strong and reviewable so it completes smoothly. If the deal fails, this amount is refunded to the party who is not at fault after review.`;

  setNotificationInTx(tx, params.buyerId, {
    type: 'deal_assurance_fee_due',
    title: 'Deal Assurance Available (48h)',
    message: `${dealRecord.vehicleTitle}: ${feePrompt}`,
    createdAt: params.now,
    link: `vehicle_${params.vehicleId}`,
    vehicleId: params.vehicleId,
    vehicleTitle: dealRecord.vehicleTitle,
    vehicleImage: dealRecord.vehicleImage,
    amount: dealRecord.fee,
    severity: 'info',
  });

  setNotificationInTx(tx, params.sellerId, {
    type: 'deal_assurance_fee_due',
    title: 'Deal Assurance Available (48h)',
    message: `${dealRecord.vehicleTitle}: ${feePrompt}`,
    createdAt: params.now,
    link: `vehicle_${params.vehicleId}`,
    vehicleId: params.vehicleId,
    vehicleTitle: dealRecord.vehicleTitle,
    vehicleImage: dealRecord.vehicleImage,
    amount: dealRecord.fee,
    severity: 'info',
  });

  return true;
}

export async function recordVehicleParticipantBid(params: {
  vehicleId: string;
  vehicle: Record<string, any>;
  userId: string;
  username: string;
  fullName?: string;
  avatarUrl?: string;
  bidAmount: number;
  now: number;
  isPreBid?: boolean;
}) {
  const { vehicleId, vehicle, userId, username, fullName, avatarUrl, bidAmount, now, isPreBid = false } = params;
  if (!vehicleId || !userId) return;

  const vPartRef = adminDb.collection('vehicles').doc(vehicleId).collection('participants').doc(userId);
  const uPartRef = adminDb.collection('users').doc(userId).collection('participations').doc(vehicleId);
  const title = `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim() || 'Vehicle Auction';
  const images = Array.isArray(vehicle.images) ? vehicle.images : [];
  const coverIdx = Number(vehicle.coverImageIndex || 0);
  const vehicleImage = String(images[coverIdx] || images[0] || '');

  try {
    await adminDb.runTransaction(async (tx) => {
      const [vPartSnap, uPartSnap] = await Promise.all([tx.get(vPartRef), tx.get(uPartRef)]);
      const prevV = vPartSnap.exists ? (vPartSnap.data() || {}) : {};
      const prevU = uPartSnap.exists ? (uPartSnap.data() || {}) : {};
      const nextHighest = Math.max(Number(prevV.highestBid || 0), Number(prevU.highestBid || 0), Number(bidAmount || 0));

      tx.set(
        vPartRef,
        {
          userId,
          username: username || 'member',
          fullName: fullName || username || 'AutoBid Member',
          avatarUrl: avatarUrl || '',
          highestBid: nextHighest,
          lastBidAt: now,
          bidCount: FieldValue.increment(1),
          isPreBid: vPartSnap.exists ? (isPreBid ? Boolean(prevV.isPreBid) : false) : isPreBid,
        },
        { merge: true }
      );

      tx.set(
        uPartRef,
        {
          vehicleId,
          userId,
          highestBid: nextHighest,
          lastBidAt: now,
          bidCount: FieldValue.increment(1),
          vehicleTitle: title,
          vehicleImage,
          listingType: String(vehicle.listingType || 'auction'),
          endTime: Number(vehicle.endTime || 0),
          status: String(vehicle.status || 'Live Auction'),
          isPreBid: uPartSnap.exists ? (isPreBid ? Boolean(prevU.isPreBid) : false) : isPreBid,
        },
        { merge: true }
      );
    });
  } catch (err) {
    console.warn('[ParticipantIndex] Non-blocking sync warning:', err);
  }
}

export async function checkBlockedIdentityDocument(params: {
  panNumber?: string;
  nationalIdNumber?: string;
  userId?: string;
}): Promise<{ blocked: boolean; reason?: string; matchedType?: 'pan' | 'national_id' }> {
  const checks: Array<{ kind: 'pan' | 'national_id'; key: string }> = [];
  const normPan = normalizeIdDocValue(params.panNumber || '');
  const normNat = normalizeIdDocValue(params.nationalIdNumber || '');

  if (normPan.length >= 5) {
    checks.push({ kind: 'pan', key: buildBlockedIdDocKey('pan', normPan) });
  }
  if (normNat.length >= 4) {
    checks.push({ kind: 'national_id', key: buildBlockedIdDocKey('national_id', normNat) });
  }

  if (checks.length === 0) {
    return { blocked: false };
  }

  const snaps = await Promise.all(
    checks.map((c) => adminDb.collection('blocked_id_documents').doc(c.key).get())
  );

  for (let i = 0; i < snaps.length; i++) {
    if (snaps[i].exists) {
      const data = snaps[i].data() || {};
      return {
        blocked: true,
        matchedType: checks[i].kind,
        reason:
          data.reason ||
          'This government ID document is permanently blocked from AutoBid due to an earlier Deal Assurance termination.',
      };
    }
  }

  return { blocked: false };
}
