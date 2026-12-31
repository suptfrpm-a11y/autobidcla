import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  Clock,
  Wallet,
  MessageCircle,
  Send,
  AlertTriangle,
  X,
  CheckCircle2,
  Ban,
  RefreshCw,
  Loader2,
  ArrowRight
} from 'lucide-react';
import { Deal, DealMessage, User } from '../types';
import { authFetch } from '../utils/apiClient';
import { getServerNow } from '../utils/serverClock';

export const UNPROTECTED_RISK_NOTICE_TEXT =
  'Auksion is not involved if this deal succeeds or fails between you two, unless the vehicle, ownership or any illegal act is involved. Continue at your own risk.';

export const CONTACT_CAUTION_UNPROTECTED_TEXT =
  'Take care when sharing personal details';

export const CONTACT_CAUTION_PROTECTED_TEXT =
  'Keep sharing safe and only share what the deal needs';

export const PROTECTED_MODE_BADGE_TEXT =
  'Protected by Auksion — this conversation may be reviewed';

export const CONTACT_BLOCKED_WARNING_TEXT =
  'Auksion is not involved if this deal succeeds or fails between you two, unless the vehicle, ownership or any illegal act is involved. Take care when sharing personal details.';

export function isDealProtected(deal?: Deal | null): boolean {
  if (!deal) return false;
  return Boolean(deal.feePaid || deal.buyerFeePaid || deal.sellerFeePaid);
}

export function formatDealFeePrompt(fee: number): string {
  const feeDisplay = Number(fee || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `Pay ₹${feeDisplay} (0.047% of the final price) from your wallet. Auksion will keep this deal strong and help you and the other party communicate so the deal is successful. If the deal fails, this amount is refunded to the party who is not at fault after review.`;
}

export function formatCountdown48h(deadlineAt?: number): { label: string; expired: boolean } {
  if (!deadlineAt) return { label: '48h window', expired: false };
  const diff = Number(deadlineAt) - getServerNow();
  if (diff <= 0) return { label: 'Window expired', expired: true };
  const totalSecs = Math.floor(diff / 1000);
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  return {
    label: `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`,
    expired: false,
  };
}

export function getDealStatusLabel(status: Deal['status']): { text: string; tone: string } {
  switch (status) {
    case 'awaiting_fees':
      return { text: 'Protection Optional', tone: 'bg-amber-50 text-amber-800 border-amber-200' };
    case 'active':
      return { text: 'Protected', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' };
    case 'completed':
      return { text: 'Completed', tone: 'bg-emerald-100 text-emerald-900 border-emerald-300' };
    case 'under_review':
      return { text: 'Under Admin Review', tone: 'bg-red-50 text-red-800 border-red-200' };
    case 'cancelled_mutual':
      return { text: 'Compromised', tone: 'bg-amber-50 text-amber-900 border-amber-200' };
    case 'cancelled_buyer':
      return { text: 'Cancelled (Buyer at Fault)', tone: 'bg-red-50 text-red-800 border-red-200' };
    case 'cancelled_seller':
      return { text: 'Cancelled (Seller at Fault)', tone: 'bg-red-50 text-red-800 border-red-200' };
    default:
      return { text: String(status), tone: 'bg-gray-100 text-gray-700 border-gray-200' };
  }
}

interface ContactCautionModalProps {
  isOpen: boolean;
  protectedMode: boolean;
  customMessage?: string;
  onClose: () => void;
  onUnderstand: () => void | Promise<void>;
}

export const ContactCautionModal: React.FC<ContactCautionModalProps> = ({
  isOpen,
  protectedMode,
  customMessage,
  onClose,
  onUnderstand,
}) => {
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  const headline = protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onUnderstand();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-white rounded-xl border border-gray-200 shadow-xl max-w-md w-full p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
              protectedMode
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                : 'bg-amber-50 border-amber-200 text-amber-700'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="flex-1">
            <h3 className="text-base font-bold text-gray-900">
              {protectedMode ? 'Safe Contact Reminder' : 'Safety Caution'}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              {protectedMode ? PROTECTED_MODE_BADGE_TEXT : 'Unprotected conversation'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 cursor-pointer"
            aria-label="Close caution"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className={`text-sm font-medium leading-relaxed border rounded-lg p-3.5 ${
            protectedMode
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
              : 'bg-amber-50/70 border-amber-200 text-gray-900'
          }`}
        >
          {customMessage || headline}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={submitting}
            className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>I understand</span>
          </button>
        </div>
      </div>
    </div>
  );
};

// Backwards-compatible wrapper if any legacy caller imports ContactBlockedWarningModal
export const ContactBlockedWarningModal: React.FC<{
  isOpen: boolean;
  dealId: string;
  protectedMode?: boolean;
  onClose: () => void;
  onAcknowledged?: () => void | Promise<void>;
}> = ({ isOpen, protectedMode = false, onClose, onAcknowledged }) => (
  <ContactCautionModal
    isOpen={isOpen}
    protectedMode={protectedMode}
    onClose={onClose}
    onUnderstand={async () => {
      await onAcknowledged?.();
    }}
  />
);

interface UnprotectedRiskModalProps {
  isOpen: boolean;
  fee?: number;
  vehicleTitle?: string;
  availableBalance?: number;
  isPaying?: boolean;
  onClose: () => void;
  onPayProtection?: () => void | Promise<void>;
  onNavigateWallet?: () => void;
  onContinueUnprotected: () => void | Promise<void>;
}

export const UnprotectedRiskModal: React.FC<UnprotectedRiskModalProps> = ({
  isOpen,
  fee = 0,
  vehicleTitle,
  availableBalance = 0,
  isPaying = false,
  onClose,
  onPayProtection,
  onNavigateWallet,
  onContinueUnprotected,
}) => {
  const [continuing, setContinuing] = useState(false);

  if (!isOpen) return null;

  const hasFeeAmount = Number(fee) > 0;
  const insufficient = hasFeeAmount && availableBalance < Number(fee);

  const handleContinue = async () => {
    setContinuing(true);
    try {
      await onContinueUnprotected();
      onClose();
    } finally {
      setContinuing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[72] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-white rounded-xl border border-gray-200 shadow-xl max-w-md w-full p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-gray-900">Continue Without Deal Protection?</h3>
              {vehicleTitle && (
                <p className="text-xs text-gray-500 truncate max-w-[240px]">{vehicleTitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 cursor-pointer"
            aria-label="Close notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs sm:text-sm text-gray-800 leading-relaxed bg-amber-50/70 border border-amber-200 rounded-lg p-3.5">
          {UNPROTECTED_RISK_NOTICE_TEXT}
        </p>

        <div className="flex flex-col gap-2 pt-1">
          {onPayProtection && (
            insufficient && onNavigateWallet ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigateWallet();
                }}
                className="w-full py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Wallet className="w-4 h-4" />
                <span>Add money to wallet (₹{Number(fee).toLocaleString('en-IN')})</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isPaying}
                onClick={() => void onPayProtection()}
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isPaying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>
                  Pay 0.047% for deal protection
                  {hasFeeAmount ? ` (₹${Number(fee).toLocaleString('en-IN')})` : ''}
                </span>
              </button>
            )
          )}

          <button
            type="button"
            disabled={continuing || isPaying}
            onClick={() => void handleContinue()}
            className="w-full py-2.5 px-4 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-gray-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {continuing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>OK, continue</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface DealAssuranceBannerProps {
  deals: Deal[];
  currentUser: User;
  onOpenDeal: (deal: Deal) => void;
  onNavigateWallet: () => void;
  onPayDealFee: (deal: Deal) => Promise<void>;
  payingDealId?: string | null;
}

export const DealAssuranceBanner: React.FC<DealAssuranceBannerProps> = ({
  deals,
  currentUser,
  onOpenDeal,
  onNavigateWallet,
  onPayDealFee,
  payingDealId,
}) => {
  const [, setTick] = useState(0);

  const openDeals = deals.filter((d) =>
    (d as any).vehicleExists !== false &&
    ['awaiting_fees', 'active', 'under_review'].includes(d.status)
  );

  useEffect(() => {
    if (openDeals.length === 0) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [openDeals.length]);

  if (openDeals.length === 0) return null;

  // Prioritize unprotected or mutual-cancel/under_review deals first
  const primaryDeal =
    openDeals.find((d) => !isDealProtected(d)) ||
    openDeals.find((d) => d.status === 'under_review' || Boolean(d.mutualCancelRequestedBy)) ||
    openDeals[0];

  const dealProtected = isDealProtected(primaryDeal);
  const availableBal = Math.max(
    0,
    Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0)
  );
  const insufficient = availableBal < Number(primaryDeal.fee || 0);
  const countdown = formatCountdown48h(primaryDeal.feeDeadlineAt);
  const statusBadge = getDealStatusLabel(primaryDeal.status);

  return (
    <div
      className={`border-b px-4 py-3 ${
        dealProtected ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'
      }`}
    >
      <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
              dealProtected
                ? 'bg-emerald-100 border-emerald-300 text-emerald-800'
                : 'bg-amber-100 border-amber-300 text-amber-800'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-gray-900 truncate">
                Deal Assurance · {primaryDeal.vehicleTitle}
              </span>
              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${statusBadge.tone}`}>
                {statusBadge.text}
              </span>
              {!dealProtected && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-900 bg-white border border-amber-300 px-2 py-0.5 rounded tabular-nums">
                  <Clock className="w-3 h-3" />
                  <span>{countdown.label}</span>
                </span>
              )}
              {openDeals.length > 1 && (
                <span className="text-[11px] font-medium text-gray-700">
                  +{openDeals.length - 1} more deal{openDeals.length > 2 ? 's' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-gray-800 leading-relaxed">
              {primaryDeal.status === 'under_review'
                ? `Cancellation under review (Reason: ${primaryDeal.cancelReason || 'Submitted'}). Open the deal to view details or reply.`
                : primaryDeal.mutualCancelRequestedBy
                ? primaryDeal.mutualCancelRequestedBy === currentUser.id
                  ? 'You requested mutual cancellation. Waiting for the other party to Agree (status becomes Compromised).'
                  : 'The other party requested a mutual cancellation. Tap Open Deal to Agree.'
                : dealProtected
                ? `${PROTECTED_MODE_BADGE_TEXT} (${
                    primaryDeal.feePaidBy === currentUser.id ? 'Paid by you' : 'Protected by counterparty'
                  }).`
                : formatDealFeePrompt(primaryDeal.fee)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!dealProtected && (
            insufficient ? (
              <button
                type="button"
                onClick={onNavigateWallet}
                className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5" />
                <span>Add money to wallet</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={payingDealId === primaryDeal.id || countdown.expired}
                onClick={() => onPayDealFee(primaryDeal)}
                className="px-3.5 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {payingDealId === primaryDeal.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                <span>Pay 0.047% (₹{Number(primaryDeal.fee).toLocaleString('en-IN')})</span>
              </button>
            )
          )}
          <button
            type="button"
            onClick={() => onOpenDeal(primaryDeal)}
            className="px-3.5 py-2 rounded-lg bg-white hover:bg-gray-50 border border-gray-300 text-gray-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>Open Deal</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface DealAssuranceFeePopupProps {
  deal: Deal | null;
  currentUser: User;
  onClose: () => void;
  onPayFee: (deal: Deal) => Promise<void>;
  onNavigateWallet: () => void;
  onOpenDeal: (deal: Deal) => void;
  isPaying?: boolean;
}

export const DealAssuranceFeePopup: React.FC<DealAssuranceFeePopupProps> = ({
  deal,
  currentUser,
  onClose,
  onPayFee,
  onNavigateWallet,
  onOpenDeal,
  isPaying = false,
}) => {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!deal) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [deal?.id]);

  if (
    !deal ||
    (deal as any).vehicleExists === false ||
    !['awaiting_fees', 'active'].includes(deal.status) ||
    isDealProtected(deal)
  ) {
    return null;
  }

  const availableBal = Math.max(
    0,
    Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0)
  );
  const insufficient = availableBal < Number(deal.fee || 0);
  const countdown = formatCountdown48h(deal.feeDeadlineAt);

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-white rounded-xl border border-gray-200 shadow-xl max-w-md w-full p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-gray-900">Protect Your Deal (Optional)</h3>
              <p className="text-xs text-gray-500 truncate max-w-[230px]">{deal.vehicleTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3.5 text-xs sm:text-sm text-gray-800 leading-relaxed space-y-1.5">
          <p>{formatDealFeePrompt(deal.fee)}</p>
          <p className="text-[11px] font-medium text-amber-900">
            Only one party (either buyer OR seller) pays once to activate Deal Protection.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200">
            <span className="text-gray-500 block">Final Price</span>
            <span className="font-bold text-gray-900 tabular-nums">
              ₹{Number(deal.finalPrice || 0).toLocaleString('en-IN')}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200">
            <span className="text-gray-500 block">Time Remaining</span>
            <span className={`font-bold tabular-nums ${countdown.expired ? 'text-rose-600' : 'text-gray-900'}`}>
              {countdown.label}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200 col-span-2 flex items-center justify-between">
            <span className="text-gray-600">Available Wallet Balance</span>
            <span className={`font-bold tabular-nums ${insufficient ? 'text-red-600' : 'text-emerald-700'}`}>
              ₹{availableBal.toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          {insufficient ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateWallet();
              }}
              className="flex-1 py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Wallet className="w-4 h-4" />
              <span>Add money to wallet</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isPaying || countdown.expired}
              onClick={() => onPayFee(deal)}
              className="flex-1 py-2.5 px-4 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isPaying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              <span>Pay ₹{Number(deal.fee).toLocaleString('en-IN')} from Wallet</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenDeal(deal);
            }}
            className="px-4 py-2.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer"
          >
            Chat Normally
          </button>
        </div>
      </div>
    </div>
  );
};

interface DealWorkspaceModalProps {
  deal: Deal | null;
  currentUser: User;
  onClose: () => void;
  onDealUpdated: (updated: Deal) => void;
  onUpdateCurrentUser?: (patch: Partial<User>) => void;
  onNavigateWallet: () => void;
}

const CANCEL_REASONS = [
  'Vehicle condition mismatch',
  'Documentation or RC issue',
  'Counterparty unresponsive',
  'Payment or financing issue',
  'Price or handover disagreement',
  'Other',
];

export const DealWorkspaceModal: React.FC<DealWorkspaceModalProps> = ({
  deal: initialDeal,
  currentUser,
  onClose,
  onDealUpdated,
  onUpdateCurrentUser,
  onNavigateWallet,
}) => {
  const [deal, setDeal] = useState<Deal | null>(initialDeal);
  const [messages, setMessages] = useState<DealMessage[]>([]);
  const [loadingDeal, setLoadingDeal] = useState(false);
  const [chatText, setChatText] = useState('');
  const [pendingResendText, setPendingResendText] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [payingFee, setPayingFee] = useState(false);
  const [showCancelPanel, setShowCancelPanel] = useState(false);
  const [cancelReason, setCancelReason] = useState(CANCEL_REASONS[0]);
  const [cancelExplanation, setCancelExplanation] = useState('');
  const [cancelVehicleCondition, setCancelVehicleCondition] = useState('');
  const [submittingCancel, setSubmittingCancel] = useState(false);
  const [counterpartyReplyText, setCounterpartyReplyText] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [cautionModal, setCautionModal] = useState<{ open: boolean; protectedMode: boolean; message?: string }>({
    open: false,
    protectedMode: false,
  });
  const [showRiskModal, setShowRiskModal] = useState(false);
  const [acknowledgingRisk, setAcknowledgingRisk] = useState(false);
  const [, setTick] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDeal(initialDeal);
    setShowCancelPanel(false);
    setFeedback(null);
    setPendingResendText('');
  }, [initialDeal?.id]);

  const fetchSingleDeal = async (vehicleId: string) => {
    setLoadingDeal(true);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(vehicleId)}`);
      const data = await res.json();
      if (res.ok && data?.success && data.deal) {
        setDeal(data.deal);
        setMessages(Array.isArray(data.messages) ? data.messages : []);
        onDealUpdated(data.deal);
      }
    } catch {
      // Keep initialDeal fallback
    } finally {
      setLoadingDeal(false);
    }
  };

  useEffect(() => {
    if (!initialDeal?.vehicleId) return;
    void fetchSingleDeal(initialDeal.vehicleId);
  }, [initialDeal?.vehicleId]);

  useEffect(() => {
    if (!deal) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [deal?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  if (!deal) return null;

  const isBuyer = deal.buyerId === currentUser.id;
  const isSeller = deal.sellerId === currentUser.id;
  const dealProtected = isDealProtected(deal);
  const hasAcknowledgedRisk = Boolean(deal.unprotectedRiskAckBy?.[currentUser.id]);
  const availableBal = Math.max(
    0,
    Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0)
  );
  const insufficient = availableBal < Number(deal.fee || 0);
  const countdown = formatCountdown48h(deal.feeDeadlineAt);
  const statusBadge = getDealStatusLabel(deal.status);
  const isTerminal = ['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status);

  const handlePayFee = async () => {
    setPayingFee(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/pay-fee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to pay Deal Assurance fee.');
      }
      if (typeof data.newBalance === 'number') {
        onUpdateCurrentUser?.({ deposits: data.newBalance });
      }
      if (data.deal) {
        setDeal(data.deal);
        onDealUpdated(data.deal);
      }
      setShowRiskModal(false);
      setFeedback({
        type: 'success',
        text: data.protectedByOtherParty
          ? 'This deal is already protected by the other party.'
          : 'Deal Protection activated. Protected Mode is now enabled for this deal.',
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Payment failed.' });
    } finally {
      setPayingFee(false);
    }
  };

  const handleAcknowledgeRisk = async (alsoSendText?: string) => {
    setAcknowledgingRisk(true);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/acknowledge-risk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (res.ok && data?.success && data.deal) {
        setDeal(data.deal);
        onDealUpdated(data.deal);
      } else {
        const nextAck = { ...(deal.unprotectedRiskAckBy || {}), [currentUser.id]: Date.now() };
        const patched = { ...deal, unprotectedRiskAckBy: nextAck };
        setDeal(patched);
        onDealUpdated(patched);
      }
      if (alsoSendText) {
        await submitDealMessage(alsoSendText, { riskAck: true, cautionAck: false });
      }
    } finally {
      setAcknowledgingRisk(false);
    }
  };

  const submitDealMessage = async (
    textValue: string,
    opts: { riskAck?: boolean; cautionAck?: boolean } = {}
  ) => {
    const trimmed = textValue.trim();
    if (!trimmed || sendingChat) return;

    if (!dealProtected && !hasAcknowledgedRisk && !opts.riskAck) {
      setPendingResendText(trimmed);
      setShowRiskModal(true);
      return;
    }

    setSendingChat(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: trimmed,
          unprotectedRiskAcknowledged: Boolean(opts.riskAck || hasAcknowledgedRisk),
          contactCautionAcknowledged: Boolean(opts.cautionAck),
        }),
      });
      const data = await res.json();

      if (res.status === 422 && data?.code === 'UNPROTECTED_RISK_NOTICE_REQUIRED') {
        setPendingResendText(trimmed);
        setShowRiskModal(true);
        return;
      }

      if (
        res.status === 422 &&
        (data?.code === 'CONTACT_CAUTION_UNPROTECTED' ||
          data?.code === 'CONTACT_CAUTION_PROTECTED' ||
          data?.code === 'CONTACT_SHARING_BLOCKED')
      ) {
        setPendingResendText(trimmed);
        setCautionModal({
          open: true,
          protectedMode: Boolean(data?.protectedMode ?? dealProtected),
          message: data?.error,
        });
        return;
      }

      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to send message.');
      }

      setChatText('');
      setPendingResendText('');
      if (data.message) {
        setMessages((prev) => [...prev, data.message]);
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to send message.' });
    } finally {
      setSendingChat(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitDealMessage(chatText);
  };

  const handleCancelAction = async (
    action: 'request_mutual' | 'agree_mutual' | 'withdraw_mutual' | 'one_sided'
  ) => {
    setSubmittingCancel(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'one_sided'
            ? {
                action,
                reason: cancelReason,
                explanation: cancelExplanation.trim(),
                vehicleCondition: cancelVehicleCondition.trim(),
              }
            : { action }
        ),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Cancellation request failed.');
      }
      if (data.deal) {
        setDeal(data.deal);
        onDealUpdated(data.deal);
      }
      setShowCancelPanel(false);
      setCancelExplanation('');
      setCancelVehicleCondition('');
      setFeedback({
        type: 'success',
        text:
          action === 'agree_mutual'
            ? 'Deal marked Compromised. Any paid Deal Assurance fee has been refunded.'
            : action === 'request_mutual'
            ? 'Mutual cancellation request sent to the other party.'
            : action === 'withdraw_mutual'
            ? 'Mutual cancellation request withdrawn.'
            : 'Deal moved to admin review.',
      });
      if (action === 'agree_mutual') {
        void fetchSingleDeal(deal.vehicleId);
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Action failed.' });
    } finally {
      setSubmittingCancel(false);
    }
  };

  const handleSubmitReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!counterpartyReplyText.trim() || submittingReply) return;
    setSubmittingReply(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reply: counterpartyReplyText.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to submit reply.');
      }
      if (data.deal) {
        setDeal(data.deal);
        onDealUpdated(data.deal);
      }
      setCounterpartyReplyText('');
      setFeedback({ type: 'success', text: 'Your response has been saved for admin review.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to submit reply.' });
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleCompleteDeal = async () => {
    setCompleting(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to complete deal.');
      }
      if (data.deal) {
        setDeal(data.deal);
        onDealUpdated(data.deal);
      }
      setFeedback({ type: 'success', text: 'Deal marked as completed.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to complete deal.' });
    } finally {
      setCompleting(false);
    }
  };

  const feePaidByLabel = deal.feePaidBy
    ? deal.feePaidBy === deal.buyerId
      ? 'Paid by Buyer'
      : 'Paid by Seller'
    : deal.buyerFeePaid
    ? 'Paid by Buyer'
    : deal.sellerFeePaid
    ? 'Paid by Seller'
    : 'Not Paid';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-xs" onClick={onClose} />
      <div
        className={`relative rounded-xl border shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden ${
          dealProtected ? 'bg-emerald-50/30 border-emerald-300' : 'bg-white border-gray-200'
        }`}
      >
        {/* Header */}
        <div
          className={`px-4 sm:px-6 py-4 border-b flex items-start justify-between gap-3 ${
            dealProtected ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-gray-200'
          }`}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1 ${
                  dealProtected ? 'text-emerald-700' : 'text-red-600'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Deal Assurance</span>
              </span>
              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${statusBadge.tone}`}>
                {statusBadge.text}
              </span>
            </div>
            <h3 className="text-base sm:text-lg font-bold text-gray-900 truncate mt-1">
              {deal.vehicleTitle}
            </h3>
            <p className="text-xs text-gray-600">
              Buyer: @{deal.buyerUsername} · Seller: @{deal.sellerUsername} · Final Price: ₹
              {Number(deal.finalPrice || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void fetchSingleDeal(deal.vehicleId)}
              disabled={loadingDeal}
              title="Refresh Deal"
              className="p-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-100 text-gray-600 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loadingDeal ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-100 text-gray-600 cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {feedback && (
            <div
              className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 ${
                feedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {feedback.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Fee Status Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-white border border-gray-200">
              <span className="text-gray-500 block">Assurance Fee (0.047%)</span>
              <span className="font-bold text-gray-900 tabular-nums">
                ₹{Number(deal.fee || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-gray-200">
              <span className="text-gray-500 block">Protection Status</span>
              <span className={`font-bold ${dealProtected ? 'text-emerald-700' : 'text-amber-700'}`}>
                {deal.buyerRefunded || deal.sellerRefunded ? 'Refunded' : feePaidByLabel}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-white border border-gray-200 col-span-2 sm:col-span-1">
              <span className="text-gray-500 block">48h Window</span>
              <span className={`font-bold tabular-nums ${!dealProtected && countdown.expired ? 'text-rose-600' : 'text-gray-900'}`}>
                {dealProtected ? 'Protected' : countdown.label}
              </span>
            </div>
          </div>

          {/* Unpaid Fee Callout (Only shown when neither party has paid yet) */}
          {(isBuyer || isSeller) && !dealProtected && !isTerminal && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-3">
              <p className="text-xs sm:text-sm text-gray-800 leading-relaxed">
                {formatDealFeePrompt(deal.fee)}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-gray-600">
                  Available Wallet: <strong className="text-gray-900">₹{availableBal.toLocaleString('en-IN')}</strong>
                </span>
                {insufficient ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateWallet();
                    }}
                    className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Wallet className="w-3.5 h-3.5" />
                    <span>Add money to wallet</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={payingFee || countdown.expired}
                    onClick={handlePayFee}
                    className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {payingFee && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Pay 0.047% for deal protection (₹{Number(deal.fee).toLocaleString('en-IN')})</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Mutual Cancellation Request Banner */}
          {!isTerminal && deal.mutualCancelRequestedBy && (
            <div className="bg-gray-50 border border-gray-300 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-gray-800">
                <strong className="block text-gray-900">Mutual Cancellation Pending</strong>
                {deal.mutualCancelRequestedBy === currentUser.id
                  ? 'You requested to mutually cancel this auction. Status becomes Compromised and any paid fee is refunded when the other party taps Agree.'
                  : 'The other party wants to cancel this auction mutually. Tap Agree to mark it Compromised and refund any paid fee.'}
              </div>
              {deal.mutualCancelRequestedBy === currentUser.id ? (
                <button
                  type="button"
                  disabled={submittingCancel}
                  onClick={() => void handleCancelAction('withdraw_mutual')}
                  className="px-3.5 py-2 rounded-lg bg-white hover:bg-gray-100 border border-gray-300 text-xs font-semibold text-gray-800 cursor-pointer shrink-0"
                >
                  Withdraw Request
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submittingCancel}
                  onClick={() => void handleCancelAction('agree_mutual')}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer shrink-0"
                >
                  Agree
                </button>
              )}
            </div>
          )}

          {/* Under Review Details & Counterparty Reply */}
          {deal.status === 'under_review' && (
            <div className="bg-red-50/70 border border-red-200 rounded-lg p-4 space-y-2.5 text-xs">
              <div className="font-bold text-red-900 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>Deal Cancellation Under Admin Review</span>
              </div>
              <p className="text-gray-800">
                <strong>Reason:</strong> {deal.cancelReason}
              </p>
              <p className="text-gray-800">
                <strong>Explanation:</strong> {deal.cancelExplanation}
              </p>
              {deal.cancelVehicleCondition && (
                <p className="text-gray-800">
                  <strong>Vehicle Condition Note:</strong> {deal.cancelVehicleCondition}
                </p>
              )}
              {deal.counterpartyReply ? (
                <div className="bg-white border border-red-200 rounded-lg p-2.5 text-gray-800">
                  <strong>Counterparty Reply:</strong> {deal.counterpartyReply}
                </div>
              ) : deal.cancelInitiatedBy !== currentUser.id ? (
                <form onSubmit={handleSubmitReply} className="space-y-2 pt-1">
                  <label className="block font-semibold text-gray-900">Your Reply to This Cancellation</label>
                  <textarea
                    rows={2}
                    value={counterpartyReplyText}
                    onChange={(e) => setCounterpartyReplyText(e.target.value)}
                    placeholder="Explain your side for the Auksion review team..."
                    className="w-full rounded-lg border border-gray-300 bg-white p-2.5 text-xs text-gray-900 focus:outline-none focus:border-red-600"
                  />
                  <button
                    type="submit"
                    disabled={submittingReply || counterpartyReplyText.trim().length < 4}
                    className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    {submittingReply ? 'Submitting...' : 'Submit Reply'}
                  </button>
                </form>
              ) : (
                <p className="text-gray-600 italic">Waiting for counterparty reply or admin decision.</p>
              )}
            </div>
          )}

          {/* Resolved Admin Decision Summary */}
          {deal.resolvedAt && (deal.adminExplanation || deal.adminRemarks) && (
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 text-xs space-y-1">
              <div className="font-bold text-gray-900">Admin Review Resolution</div>
              {deal.faultParty && deal.faultParty !== 'none' && (
                <p className="text-red-700 font-semibold">
                  Fault Party: {deal.faultParty === 'buyer' ? 'Buyer' : 'Seller'}
                </p>
              )}
              {deal.adminExplanation && (
                <p className="text-gray-800">
                  <strong>Explanation:</strong> {deal.adminExplanation}
                </p>
              )}
              {deal.adminRemarks && (
                <p className="text-gray-700">
                  <strong>Remarks:</strong> {deal.adminRemarks}
                </p>
              )}
            </div>
          )}

          {/* Deal Chat Box (Open for both Protected and Normal chats) */}
          <div
            className={`rounded-lg overflow-hidden flex flex-col border ${
              dealProtected ? 'border-emerald-300 bg-emerald-50/60' : 'border-gray-200 bg-white'
            }`}
          >
            <div
              className={`px-3.5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs ${
                dealProtected
                  ? 'bg-emerald-100/80 border-emerald-300 text-emerald-950'
                  : 'bg-gray-50 border-gray-200 text-gray-900'
              }`}
            >
              <span className="font-bold inline-flex items-center gap-1.5">
                {dealProtected ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{dealProtected ? PROTECTED_MODE_BADGE_TEXT : 'Deal Chat'}</span>
              </span>
              {!dealProtected && (
                <span className="text-[11px] font-medium text-amber-800">Unprotected</span>
              )}
            </div>

            {!dealProtected && !hasAcknowledgedRisk && !isTerminal && (
              <div className="p-3.5 bg-amber-50 border-b border-amber-200 space-y-2.5 text-xs">
                <p className="text-gray-800 leading-relaxed">{UNPROTECTED_RISK_NOTICE_TEXT}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {insufficient ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigateWallet();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                    >
                      Add money to wallet
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={payingFee || countdown.expired}
                      onClick={handlePayFee}
                      className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-semibold cursor-pointer"
                    >
                      Pay 0.047% for deal protection
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={acknowledgingRisk}
                    onClick={() => void handleAcknowledgeRisk()}
                    className="px-3 py-1.5 rounded-lg bg-white hover:bg-gray-100 border border-gray-300 text-gray-900 font-semibold cursor-pointer"
                  >
                    {acknowledgingRisk ? 'Saving...' : 'OK, continue'}
                  </button>
                </div>
              </div>
            )}

            <div
              className={`h-56 overflow-y-auto p-3.5 space-y-2.5 ${
                dealProtected ? 'bg-emerald-50/40' : 'bg-gray-50/40'
              }`}
            >
              {messages.length === 0 ? (
                <p className="text-xs text-gray-500 text-center py-8">
                  No deal messages yet. Coordinate vehicle inspection, RC transfer, and handover here.
                </p>
              ) : (
                messages.map((m) => {
                  const isMe = m.senderId === currentUser.id;
                  return (
                    <div key={m.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`max-w-[82%] px-3 py-2 rounded-lg text-xs ${
                          isMe
                            ? dealProtected
                              ? 'bg-emerald-800 text-white'
                              : 'bg-gray-900 text-white'
                            : dealProtected
                            ? 'bg-white border border-emerald-200 text-gray-900'
                            : 'bg-white border border-gray-200 text-gray-900'
                        }`}
                      >
                        <div className={`text-[10px] mb-0.5 ${isMe ? 'text-gray-200' : 'text-gray-500'}`}>
                          @{m.senderUsername}
                        </div>
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {!isTerminal && (
              <form
                onSubmit={handleSendChat}
                className={`p-2.5 border-t flex items-center gap-2 ${
                  dealProtected ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-gray-200'
                }`}
              >
                <input
                  type="text"
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder="Write a message about this deal..."
                  className="flex-1 bg-white border border-gray-200 rounded-lg px-3 py-2 text-xs text-gray-900 focus:outline-none focus:border-red-600"
                />
                <button
                  type="submit"
                  disabled={!chatText.trim() || sendingChat}
                  className={`px-3.5 py-2 rounded-lg disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    dealProtected ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {sendingChat ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>Send</span>
                </button>
              </form>
            )}
          </div>

          {/* Cancel Deal Panel */}
          {showCancelPanel && !isTerminal && (
            <div className="border border-gray-200 rounded-lg p-4 bg-gray-50 space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <h4 className="font-bold text-gray-900 text-sm">Cancel This Auction</h4>
                <button
                  type="button"
                  onClick={() => setShowCancelPanel(false)}
                  className="text-gray-500 hover:text-gray-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* (a) Mutual cancel */}
              <div className="bg-white border border-gray-200 rounded-lg p-3 space-y-2">
                <div className="font-semibold text-gray-900">Option A: Mutual Cancellation (No Explanation Needed)</div>
                <p className="text-gray-600">
                  When both buyer and seller agree to cancel, the deal status becomes Compromised and any paid protection fee is refunded to whoever paid it.
                </p>
                {deal.mutualCancelRequestedBy && deal.mutualCancelRequestedBy !== currentUser.id ? (
                  <button
                    type="button"
                    disabled={submittingCancel}
                    onClick={() => void handleCancelAction('agree_mutual')}
                    className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                  >
                    Agree
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={submittingCancel || deal.mutualCancelRequestedBy === currentUser.id}
                    onClick={() => void handleCancelAction('request_mutual')}
                    className="px-3.5 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white font-semibold cursor-pointer"
                  >
                    {deal.mutualCancelRequestedBy === currentUser.id
                      ? 'Mutual Cancel Requested'
                      : 'Request Mutual Cancel'}
                  </button>
                )}
              </div>

              {/* (b) One-sided cancel */}
              {deal.status !== 'under_review' && (
                <div className="bg-white border border-gray-200 rounded-lg p-3 space-y-2.5">
                  <div className="font-semibold text-gray-900">Option B: One-Sided Cancellation (Admin Review)</div>
                  <p className="text-gray-600">
                    The deal moves to Admin Review. The other party will see your reason and can reply. Any paid fee is refunded to the non-at-fault party after verification.
                  </p>
                  <div>
                    <label className="block font-medium text-gray-700 mb-1">Reason</label>
                    <select
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                    >
                      {CANCEL_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-gray-700 mb-1">Vehicle Condition Notes (optional)</label>
                    <input
                      type="text"
                      value={cancelVehicleCondition}
                      onChange={(e) => setCancelVehicleCondition(e.target.value)}
                      placeholder="e.g., Engine warning light or undisclosed body damage..."
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-gray-700 mb-1">Brief Explanation</label>
                    <textarea
                      rows={2}
                      value={cancelExplanation}
                      onChange={(e) => setCancelExplanation(e.target.value)}
                      placeholder="Describe why this deal cannot proceed..."
                      className="w-full rounded-lg border border-gray-200 bg-white p-2.5 text-xs text-gray-900"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={submittingCancel || cancelExplanation.trim().length < 5}
                    onClick={() => void handleCancelAction('one_sided')}
                    className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                  >
                    {submittingCancel ? 'Submitting...' : 'Submit for Admin Review'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 sm:px-6 py-3 border-t border-gray-200 bg-gray-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!isTerminal && (
              <button
                type="button"
                onClick={() => setShowCancelPanel((prev) => !prev)}
                className="px-3.5 py-2 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>Cancel this auction</span>
              </button>
            )}
            {deal.status === 'active' && (
              <button
                type="button"
                disabled={completing}
                onClick={handleCompleteDeal}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{completing ? 'Saving...' : 'Mark Deal Completed'}</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Close</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <UnprotectedRiskModal
        isOpen={showRiskModal}
        fee={deal.fee}
        vehicleTitle={deal.vehicleTitle}
        availableBalance={availableBal}
        isPaying={payingFee}
        onClose={() => setShowRiskModal(false)}
        onPayProtection={handlePayFee}
        onNavigateWallet={() => {
          onClose();
          onNavigateWallet();
        }}
        onContinueUnprotected={() => handleAcknowledgeRisk(pendingResendText || undefined)}
      />

      <ContactCautionModal
        isOpen={cautionModal.open}
        protectedMode={cautionModal.protectedMode}
        customMessage={cautionModal.message}
        onClose={() => setCautionModal((prev) => ({ ...prev, open: false }))}
        onUnderstand={async () => {
          if (pendingResendText.trim()) {
            await submitDealMessage(pendingResendText, {
              riskAck: true,
              cautionAck: true,
            });
          }
        }}
      />
    </div>
  );
};
