import React, { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw, Loader2 } from 'lucide-react';
import { authFetch } from '../../utils/apiClient';
import { ChatDeal } from '../../types';

interface AdminDealsProps {
  adminOtpToken?: string;
  onRequestOtpVerification?: () => void;
}

const statusStyle: Record<string, string> = {
  involved: 'bg-blue-100 text-blue-800',
  disputed: 'bg-red-100 text-red-800',
  closed: 'bg-gray-200 text-gray-700'
};

export const AdminDeals: React.FC<AdminDealsProps> = ({ adminOtpToken = '', onRequestOtpVerification }) => {
  const [deals, setDeals] = useState<ChatDeal[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/admin/deals');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to load deals.');
      setDeals(Array.isArray(data.deals) ? data.deals : []);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to load deals.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const resolveDeal = async (chatId: string, action: 'refund' | 'release') => {
    setBusyId(chatId);
    setNotice(null);
    try {
      const res = await authFetch(`/api/admin/deals/${encodeURIComponent(chatId)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-otp-token': adminOtpToken },
        body: JSON.stringify({ action, note: notes[chatId] || '' })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 && data?.code === 'ADMIN_OTP_REQUIRED') {
        onRequestOtpVerification?.();
        setNotice({ type: 'error', text: 'Admin Email OTP verification is required first.' });
        return;
      }
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Action failed.');
      setNotice({ type: 'success', text: action === 'refund' ? 'Fee refunded to the payer wallet.' : 'Fee released to AutoBid.' });
      await load();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Action failed.' });
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-blue-700" />
          <h2 className="text-base font-bold text-gray-900">Deal involvement fees & cancellation reviews</h2>
        </div>
        <button onClick={load} className="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
          <RefreshCw className="w-3 h-3" /> Refresh
        </button>
      </div>

      {notice && (
        <p className={`text-xs font-medium ${notice.type === 'success' ? 'text-emerald-700' : 'text-red-700'}`}>{notice.text}</p>
      )}

      {loading ? (
        <div className="p-6 text-center text-gray-500"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
      ) : deals.length === 0 ? (
        <p className="text-xs text-gray-500">No paid deals yet.</p>
      ) : (
        <div className="space-y-3">
          {deals.map((d) => (
            <div key={d.chatId} className="p-4 rounded-xl border border-gray-200 bg-white space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <p className="text-sm font-bold text-gray-900">{d.vehicleTitle || 'Vehicle'}</p>
                  <p className="text-xs text-gray-500 tabular-nums">
                    Deal price ₹{Number(d.dealPrice || 0).toLocaleString()} · Fee ₹{Number(d.feeAmount || 0).toLocaleString()} · {d.feeStatus || 'n/a'}
                  </p>
                </div>
                <span className={`px-2 py-1 rounded-md text-[11px] font-bold ${statusStyle[d.status] || 'bg-gray-100 text-gray-700'}`}>{d.status}</span>
              </div>
              <p className="text-[11px] text-gray-500 break-all">
                Seller: {d.sellerId} · Buyer: {d.buyerId} · Paid by: {d.payerId}
              </p>
              {d.disputeReasons && Object.entries(d.disputeReasons).map(([uid, reason]) => (
                <p key={uid} className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-2">
                  <strong>{uid === d.sellerId ? 'Seller' : uid === d.buyerId ? 'Buyer' : 'User'} ({uid}):</strong> {reason}
                </p>
              ))}
              {d.feeStatus === 'held' && (
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    value={notes[d.chatId] || ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [d.chatId]: e.target.value }))}
                    placeholder="Review note (optional)"
                    className="flex-1 min-w-[160px] border border-gray-300 rounded-lg px-2 py-1.5 text-xs"
                  />
                  <button
                    disabled={busyId === d.chatId}
                    onClick={() => resolveDeal(d.chatId, 'refund')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    Refund fee to payer
                  </button>
                  <button
                    disabled={busyId === d.chatId}
                    onClick={() => resolveDeal(d.chatId, 'release')}
                    className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    Release to AutoBid
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
