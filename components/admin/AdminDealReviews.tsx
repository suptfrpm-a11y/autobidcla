import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Ban,
  Gavel,
  Trash2
} from 'lucide-react';
import { Deal, DealDisciplinaryAction, DealStatus, User } from '../../types';
import { authFetch } from '../../utils/apiClient';
import { getDealStatusLabel } from '../DealAssuranceModalBanner';

interface AdminDealReviewsProps {
  currentUser: User | null;
  adminOtpToken: string;
  onRequestOtpVerification: () => void;
  refreshTrigger?: number;
}

const STATUS_FILTER_OPTIONS: { value: 'all' | DealStatus; label: string }[] = [
  { value: 'under_review', label: 'Under Review' },
  { value: 'all', label: 'All Deals' },
  { value: 'awaiting_fees', label: 'Awaiting Fees' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled_mutual', label: 'Compromised (Mutual Cancel)' },
  { value: 'cancelled_buyer', label: 'Buyer at Fault' },
  { value: 'cancelled_seller', label: 'Seller at Fault' },
];

export const AdminDealReviews: React.FC<AdminDealReviewsProps> = ({
  adminOtpToken,
  onRequestOtpVerification,
  refreshTrigger = 0,
}) => {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | DealStatus>('under_review');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string>('');
  const [selectedDeal, setSelectedDeal] = useState<Deal | null>(null);

  // Resolution Form State
  const [decision, setDecision] = useState<'approve_refund' | 'mark_buyer_at_fault' | 'mark_seller_at_fault'>('approve_refund');
  const [explanation, setExplanation] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');
  const [disciplinaryAction, setDisciplinaryAction] = useState<DealDisciplinaryAction>('none');
  const [suspensionDays, setSuspensionDays] = useState<number>(7);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [cleaningOrphans, setCleaningOrphans] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadDeals = async (reset: boolean, cursorArg?: string | null) => {
    if (reset) {
      setLoading(true);
      setError('');
    } else {
      setLoadingMore(true);
    }

    try {
      const params = new URLSearchParams({
        status: statusFilter,
        limit: '50',
      });
      if (!reset && cursorArg) {
        params.set('cursor', cursorArg);
      }

      const res = await authFetch(`/api/admin/deals?${params.toString()}`);
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to load Deal Assurance queue.');
      }

      const fetched: Deal[] = Array.isArray(data.deals) ? data.deals : [];
      setDeals((prev) => {
        if (reset) return fetched;
        const map = new Map<string, Deal>();
        for (const d of prev) map.set(d.id, d);
        for (const d of fetched) map.set(d.id, d);
        return Array.from(map.values());
      });
      setHasMore(Boolean(data.hasMore));
      setNextCursor(data.nextCursor || null);

      if (reset) {
        setSelectedDeal((prev) => {
          if (prev) {
            const match = fetched.find((d) => d.id === prev.id);
            if (match) return match;
          }
          return fetched[0] || null;
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load Deal Assurance deals.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadDeals(true);
  }, [statusFilter, refreshTrigger]);

  useEffect(() => {
    setFeedback(null);
    setExplanation('');
    setRemarks('');
    setDisciplinaryAction('none');
    setSuspensionDays(7);
    setDecision('approve_refund');
  }, [selectedDeal?.id]);

  const handleResolveDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDeal || submitting) return;

    if (!adminOtpToken) {
      onRequestOtpVerification();
      return;
    }

    if (explanation.trim().length < 5) {
      setFeedback({ type: 'error', text: 'Please enter a written explanation (at least 5 characters).' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/admin/deals/${encodeURIComponent(selectedDeal.vehicleId)}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-otp-token': adminOtpToken,
        },
        body: JSON.stringify({
          decision,
          explanation: explanation.trim(),
          remarks: remarks.trim(),
          disciplinaryAction: decision === 'approve_refund' ? 'none' : disciplinaryAction,
          suspensionDays: Number(suspensionDays) || 7,
        }),
      });
      const data = await res.json();
      if (res.status === 401 || res.status === 403) {
        if (String(data?.error || '').toLowerCase().includes('otp')) {
          onRequestOtpVerification();
          return;
        }
      }
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to resolve deal.');
      }

      if (data.deal) {
        setDeals((prev) => prev.map((d) => (d.id === data.deal.id ? data.deal : d)));
        setSelectedDeal(data.deal);
      }
      setFeedback({
        type: 'success',
        text: `Deal resolved. Buyer refunded ₹${Number(data.buyerRefundedAmount || 0).toLocaleString('en-IN')}, Seller refunded ₹${Number(data.sellerRefundedAmount || 0).toLocaleString('en-IN')}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Could not resolve deal.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCleanOrphanDeals = async () => {
    setCleaningOrphans(true);
    setFeedback(null);
    setError(null);
    try {
      const res = await authFetch('/api/admin/deals/clean-orphans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Could not clean orphan deals.');
      }
      const deletedCount = Number(data.deletedDeals || 0);
      const scannedCount = Number(data.scanned || 0);
      setFeedback({
        type: 'success',
        text:
          deletedCount > 0
            ? `Scanned ${scannedCount} deals and deleted ${deletedCount} orphan deal${deletedCount === 1 ? '' : 's'}.`
            : `Scanned ${scannedCount} deals. No orphan deals found.`,
      });
      await loadDeals(true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Could not clean orphan deals.' });
    } finally {
      setCleaningOrphans(false);
    }
  };

  const isSelectedResolved = Boolean(
    selectedDeal &&
      ['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(selectedDeal.status)
  );

  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-red-600" />
            <span>Deal Assurance Reviews</span>
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Inspect cancelled or disputed deals, verify fault party, refund Deal Assurance fees, and apply disciplinary actions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | DealStatus)}
            className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-800"
          >
            {STATUS_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void handleCleanOrphanDeals()}
            disabled={cleaningOrphans || loading}
            className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-50 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {cleaningOrphans ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            <span>Clean orphan deals</span>
          </button>

          <button
            type="button"
            onClick={() => void loadDeals(true)}
            disabled={loading || cleaningOrphans}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`m-4 p-3 rounded-lg border text-xs flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.type === 'success' ? (
            <ShieldCheck className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {error && (
        <div className="m-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-xs text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-gray-400" />
          Loading Deal Assurance queue...
        </div>
      ) : deals.length === 0 ? (
        <div className="py-12 text-center text-xs text-gray-500 px-4">
          <Gavel className="w-7 h-7 mx-auto mb-2 text-gray-300" />
          No deals found for this status filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[460px]">
          {/* Left Queue */}
          <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-e border-gray-200 divide-y divide-gray-100 max-h-[640px] overflow-y-auto">
            {deals.map((deal) => {
              const badge = getDealStatusLabel(deal.status);
              const isSelected = selectedDeal?.id === deal.id;
              return (
                <button
                  key={deal.id}
                  type="button"
                  onClick={() => setSelectedDeal(deal)}
                  className={`w-full text-start p-4 hover:bg-gray-50 transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                    isSelected ? 'bg-red-50/50 border-s-4 border-s-red-600' : ''
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${badge.tone}`}>
                        {badge.text}
                      </span>
                      <span className="text-[11px] text-gray-500 tabular-nums">
                        Fee ₹{Number(deal.fee || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-gray-900 truncate">{deal.vehicleTitle}</div>
                    <div className="text-[11px] text-gray-600 truncate">
                      Buyer: @{deal.buyerUsername} · Seller: @{deal.sellerUsername}
                    </div>
                    {deal.cancelReason && (
                      <div className="text-[11px] text-red-700 truncate">
                        Reason: {deal.cancelReason}
                      </div>
                    )}
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-400 shrink-0 mt-1" />
                </button>
              );
            })}

            {hasMore && nextCursor && (
              <div className="p-3 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadDeals(false, nextCursor)}
                  className="px-4 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer disabled:opacity-50"
                >
                  {loadingMore ? 'Loading...' : 'Load more'}
                </button>
              </div>
            )}
          </div>

          {/* Right Detail & Resolution */}
          <div className="lg:col-span-7 p-5 space-y-4 overflow-y-auto max-h-[640px]">
            {selectedDeal && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-gray-200">
                  <div>
                    <h3 className="text-base font-bold text-gray-900">{selectedDeal.vehicleTitle}</h3>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Deal ID: <span className="font-mono">{selectedDeal.id}</span> · Final Price: ₹
                      {Number(selectedDeal.finalPrice || 0).toLocaleString('en-IN')}
                    </p>
                  </div>
                  <span className={`text-xs font-semibold px-2.5 py-1 rounded border ${getDealStatusLabel(selectedDeal.status).tone}`}>
                    {getDealStatusLabel(selectedDeal.status).text}
                  </span>
                </div>

                {/* Party & Fee Info */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 space-y-1">
                    <div className="font-bold text-gray-900">Buyer: @{selectedDeal.buyerUsername}</div>
                    <div className="text-gray-600">
                      Protection Fee:{' '}
                      <strong
                        className={
                          selectedDeal.buyerFeePaid ||
                          (selectedDeal.feePaid && selectedDeal.feePaidBy === selectedDeal.buyerId)
                            ? 'text-emerald-700'
                            : 'text-gray-600'
                        }
                      >
                        {selectedDeal.buyerRefunded
                          ? 'Refunded'
                          : selectedDeal.buyerFeePaid ||
                            (selectedDeal.feePaid && selectedDeal.feePaidBy === selectedDeal.buyerId)
                          ? `Paid (₹${Number(
                              selectedDeal.buyerFeeAmountPaid || selectedDeal.feeAmountPaid || selectedDeal.fee
                            ).toLocaleString('en-IN')})`
                          : selectedDeal.feePaid || selectedDeal.sellerFeePaid
                          ? 'Covered by Seller'
                          : 'Unpaid'}
                      </strong>
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 space-y-1">
                    <div className="font-bold text-gray-900">Seller: @{selectedDeal.sellerUsername}</div>
                    <div className="text-gray-600">
                      Protection Fee:{' '}
                      <strong
                        className={
                          selectedDeal.sellerFeePaid ||
                          (selectedDeal.feePaid && selectedDeal.feePaidBy === selectedDeal.sellerId)
                            ? 'text-emerald-700'
                            : 'text-gray-600'
                        }
                      >
                        {selectedDeal.sellerRefunded
                          ? 'Refunded'
                          : selectedDeal.sellerFeePaid ||
                            (selectedDeal.feePaid && selectedDeal.feePaidBy === selectedDeal.sellerId)
                          ? `Paid (₹${Number(
                              selectedDeal.sellerFeeAmountPaid || selectedDeal.feeAmountPaid || selectedDeal.fee
                            ).toLocaleString('en-IN')})`
                          : selectedDeal.feePaid || selectedDeal.buyerFeePaid
                          ? 'Covered by Buyer'
                          : 'Unpaid'}
                      </strong>
                    </div>
                  </div>
                </div>

                {/* Cancellation & Reply Context */}
                {(selectedDeal.cancelReason || selectedDeal.cancelExplanation || selectedDeal.counterpartyReply) && (
                  <div className="bg-red-50/70 border border-red-200 rounded-lg p-3.5 text-xs space-y-1.5">
                    <div className="font-bold text-rose-900">Cancellation & Dispute Context</div>
                    {selectedDeal.cancelReason && (
                      <p className="text-gray-800">
                        <strong>Reason:</strong> {selectedDeal.cancelReason}
                      </p>
                    )}
                    {selectedDeal.cancelExplanation && (
                      <p className="text-gray-800">
                        <strong>Explanation:</strong> {selectedDeal.cancelExplanation}
                      </p>
                    )}
                    {selectedDeal.cancelVehicleCondition && (
                      <p className="text-gray-800">
                        <strong>Vehicle Condition:</strong> {selectedDeal.cancelVehicleCondition}
                      </p>
                    )}
                    {selectedDeal.counterpartyReply && (
                      <p className="text-gray-800 bg-white border border-red-200 rounded p-2 mt-1">
                        <strong>Counterparty Reply:</strong> {selectedDeal.counterpartyReply}
                      </p>
                    )}
                  </div>
                )}

                {Boolean(selectedDeal.contactWarningCount) && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    Contact-sharing warning triggered <strong>{selectedDeal.contactWarningCount}</strong> time(s) on this deal.
                  </div>
                )}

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

                {isSelectedResolved ? (
                  <div className="p-4 rounded-lg bg-gray-50 border border-gray-200 text-xs space-y-1.5">
                    <div className="font-bold text-gray-900">Resolution Recorded</div>
                    {selectedDeal.faultParty && (
                      <p>
                        <strong>Fault Party:</strong> {selectedDeal.faultParty}
                      </p>
                    )}
                    {selectedDeal.adminExplanation && (
                      <p>
                        <strong>Written Explanation:</strong> {selectedDeal.adminExplanation}
                      </p>
                    )}
                    {selectedDeal.adminRemarks && (
                      <p>
                        <strong>Guilty Party Remarks:</strong> {selectedDeal.adminRemarks}
                      </p>
                    )}
                    {selectedDeal.disciplinaryAction && selectedDeal.disciplinaryAction !== 'none' && (
                      <p className="text-red-700 font-semibold">
                        Disciplinary Action: {selectedDeal.disciplinaryAction.replace(/_/g, ' ')}
                      </p>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleResolveDeal} className="border border-gray-200 rounded-lg p-4 space-y-3 bg-gray-50/50 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-bold text-gray-900 text-sm">Admin Decision & Refund Resolution</h4>
                      {!adminOtpToken && (
                        <button
                          type="button"
                          onClick={onRequestOtpVerification}
                          className="text-xs font-semibold text-red-600 hover:underline cursor-pointer"
                        >
                          Verify Admin OTP
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setDecision('approve_refund')}
                        className={`p-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                          decision === 'approve_refund'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-gray-800 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        Approve refund
                      </button>
                      <button
                        type="button"
                        onClick={() => setDecision('mark_buyer_at_fault')}
                        className={`p-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                          decision === 'mark_buyer_at_fault'
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-white text-gray-800 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        Mark buyer at fault
                      </button>
                      <button
                        type="button"
                        onClick={() => setDecision('mark_seller_at_fault')}
                        className={`p-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                          decision === 'mark_seller_at_fault'
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-white text-gray-800 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        Mark seller at fault
                      </button>
                    </div>

                    <p className="text-[11px] text-gray-600">
                      {decision === 'approve_refund'
                        ? 'Refunds paid Deal Assurance fees to both Buyer and Seller.'
                        : decision === 'mark_buyer_at_fault'
                        ? 'Refunds Seller Deal Assurance fee (if paid) and marks Buyer at fault.'
                        : 'Refunds Buyer Deal Assurance fee (if paid) and marks Seller at fault.'}
                    </p>

                    <div>
                      <label className="block font-semibold text-gray-800 mb-1">
                        Written Explanation (required)
                      </label>
                      <textarea
                        rows={2}
                        value={explanation}
                        onChange={(e) => setExplanation(e.target.value)}
                        placeholder="Summarize review findings, vehicle condition verification, and refund rationale..."
                        className="w-full rounded-lg border border-gray-200 bg-white p-2.5 text-xs text-gray-900"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-gray-800 mb-1">
                        Remarks on Guilty Party
                      </label>
                      <input
                        type="text"
                        value={remarks}
                        onChange={(e) => setRemarks(e.target.value)}
                        placeholder="Remarks stored on deal and audit log..."
                        className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                      />
                    </div>

                    {decision !== 'approve_refund' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label className="block font-semibold text-gray-800 mb-1">Disciplinary Action</label>
                          <select
                            value={disciplinaryAction}
                            onChange={(e) => setDisciplinaryAction(e.target.value as DealDisciplinaryAction)}
                            className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                          >
                            <option value="none">No account penalty</option>
                            <option value="warning">Record official warning</option>
                            <option value="temporary_suspension">Temporary suspension</option>
                            <option value="permanent_termination">
                              Permanent termination{' '}
                              {decision === 'mark_buyer_at_fault' ? '(blocks ID reuse)' : '(permanent ban)'}
                            </option>
                          </select>
                        </div>

                        {disciplinaryAction === 'temporary_suspension' && (
                          <div>
                            <label className="block font-semibold text-gray-800 mb-1">Suspension Days</label>
                            <input
                              type="number"
                              min={1}
                              max={365}
                              value={suspensionDays}
                              onChange={(e) => setSuspensionDays(Number(e.target.value) || 7)}
                              className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {decision === 'mark_buyer_at_fault' && disciplinaryAction === 'permanent_termination' && (
                      <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-[11px] text-red-800 flex items-start gap-2">
                        <Ban className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          Buyer's verified PAN/National ID will be hashed into blocked_id_documents and preserved on user_private so those ID documents cannot be reused to create another account.
                        </span>
                      </div>
                    )}

                    <div className="flex justify-end pt-1">
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{adminOtpToken ? 'Submit Decision & Process Refund' : 'Verify OTP & Resolve Deal'}</span>
                      </button>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
