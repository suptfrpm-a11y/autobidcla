import React, { useState, useEffect, useRef } from 'react';
import { Tag, Plus, RefreshCw, X, CheckCircle2, AlertTriangle, Trash2 } from 'lucide-react';
import { db, collection, addDoc, updateDoc, deleteDoc, doc } from '../../firebase';
import { Coupon, User } from '../../types';
import { logAdminAction } from './adminAuditHelper';
import {
  ADMIN_PAGE_SIZE,
  fetchCollectionPage,
  mergeUniqueById,
  getAdminCollectionCache,
  setAdminCollectionCache,
  updateAdminCollectionCacheItems,
  clearAdminCollectionCache
} from '../../utils/adminPagination';

interface AdminCouponsProps {
  currentUser: User;
}

export const AdminCoupons: React.FC<AdminCouponsProps> = ({ currentUser }) => {
  const cachedCoupons = getAdminCollectionCache<Coupon>('admin_coupons');
  const [coupons, setCoupons] = useState<Coupon[]>(() => cachedCoupons?.items || []);
  const [hasMoreCoupons, setHasMoreCoupons] = useState<boolean>(() => cachedCoupons?.hasMore ?? true);
  const [isLoadingMoreCoupons, setIsLoadingMoreCoupons] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const lastDocRef = useRef<any>(cachedCoupons?.lastDoc ?? null);
  const orderByRef = useRef<boolean>(cachedCoupons?.usedOrderBy ?? true);

  const [showAddModal, setShowAddModal] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [newCoupon, setNewCoupon] = useState({
    code: '',
    discountType: 'percent' as 'percent' | 'flat',
    value: 20,
    maxUses: 100,
    daysValid: 30,
    description: ''
  });

  const loadCouponsPage = async (reset = false, options?: { forceRefresh?: boolean }) => {
    if (reset && !options?.forceRefresh) {
      const cached = getAdminCollectionCache<Coupon>('admin_coupons');
      if (cached) {
        lastDocRef.current = cached.lastDoc;
        orderByRef.current = cached.usedOrderBy;
        setCoupons(cached.items);
        setHasMoreCoupons(cached.hasMore);
        return;
      }
    }
    if (isLoadingMoreCoupons && !reset) return;
    setIsLoadingMoreCoupons(true);
    try {
      const cursor = reset ? null : lastDocRef.current;
      const res = await fetchCollectionPage<Coupon>('coupons', {
        orderByField: 'createdAt',
        orderDirection: 'desc',
        pageSize: ADMIN_PAGE_SIZE,
        cursor,
        canOrderBy: orderByRef.current,
      });
      orderByRef.current = res.usedOrderBy;
      lastDocRef.current = res.lastDoc;
      setHasMoreCoupons(res.hasMore);

      const nextList = (reset ? res.items : mergeUniqueById(coupons, res.items))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      setCoupons(nextList);
      setAdminCollectionCache('admin_coupons', {
        items: nextList,
        lastDoc: res.lastDoc,
        hasMore: res.hasMore,
        usedOrderBy: res.usedOrderBy,
        loadedAt: Date.now(),
      });
    } catch (err) {
      console.warn('Coupons fetch error:', err);
    } finally {
      setIsLoadingMoreCoupons(false);
    }
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      clearAdminCollectionCache('admin_coupons');
      await loadCouponsPage(true, { forceRefresh: true });
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void loadCouponsPage(true);
  }, []);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 4000);
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = newCoupon.code.trim().toUpperCase();
    if (!cleanCode) return;

    try {
      const expiresAt = Date.now() + newCoupon.daysValid * 86400000;
      const createdAt = Date.now();
      const payload = {
        code: cleanCode,
        discountType: newCoupon.discountType,
        value: newCoupon.value,
        maxUses: newCoupon.maxUses,
        usedCount: 0,
        expiresAt,
        isActive: true,
        description: newCoupon.description,
        createdAt
      };
      const docRef = await addDoc(collection(db, 'coupons'), payload);

      const createdCoupon: Coupon = { id: docRef.id, ...payload };
      setCoupons(prev => {
        const next = [createdCoupon, ...prev];
        updateAdminCollectionCacheItems<Coupon>('admin_coupons', () => next);
        return next;
      });

      await logAdminAction(
        currentUser,
        'CREATE_COUPON',
        'coupons',
        docRef.id,
        `Created promo code ${cleanCode}: ${newCoupon.value}${newCoupon.discountType === 'percent' ? '%' : ' INR'} off`
      );

      setShowAddModal(false);
      setNewCoupon({
        code: '',
        discountType: 'percent',
        value: 20,
        maxUses: 100,
        daysValid: 30,
        description: ''
      });
      showNotice('success', `Coupon code ${cleanCode} created successfully.`);
    } catch (err: any) {
      showNotice('error', 'Failed to create coupon: ' + err.message);
    }
  };

  const handleToggleCoupon = async (coupon: Coupon) => {
    try {
      const nextActive = !coupon.isActive;
      await updateDoc(doc(db, 'coupons', coupon.id), {
        isActive: nextActive
      });
      setCoupons(prev => {
        const next = prev.map(c => c.id === coupon.id ? { ...c, isActive: nextActive } : c);
        updateAdminCollectionCacheItems<Coupon>('admin_coupons', () => next);
        return next;
      });
      await logAdminAction(currentUser, 'TOGGLE_COUPON', 'coupons', coupon.id, `Set isActive=${nextActive} for ${coupon.code}`);
    } catch (err: any) {
      showNotice('error', 'Failed to toggle coupon: ' + err.message);
    }
  };

  const handleDeleteCoupon = async (coupon: Coupon) => {
    if (confirmDeleteId !== coupon.id) {
      setConfirmDeleteId(coupon.id);
      return;
    }
    setConfirmDeleteId(null);
    try {
      await deleteDoc(doc(db, 'coupons', coupon.id));
      setCoupons(prev => {
        const next = prev.filter(c => c.id !== coupon.id);
        updateAdminCollectionCacheItems<Coupon>('admin_coupons', () => next);
        return next;
      });
      await logAdminAction(currentUser, 'DELETE_COUPON', 'coupons', coupon.id, `Deleted coupon code ${coupon.code}`);
      showNotice('success', `Coupon ${coupon.code} deleted.`);
    } catch (err: any) {
      showNotice('error', 'Failed to delete coupon: ' + err.message);
    }
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div className={`p-3.5 rounded-lg border text-xs font-medium flex items-center justify-between ${
          notice.type === 'success'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-red-50 border-red-200 text-red-800'
        }`}>
          <span className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{notice.text}</span>
          </span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-lg border border-gray-200 shadow-xs">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Coupons & Discount Management</h2>
          <p className="text-xs text-gray-500 mt-1">
            Schedule promotional discounts, fee waivers, and coupon codes for marketplace users.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRefreshing || isLoadingMoreCoupons}
            onClick={handleRefresh}
            className="px-3 py-2 bg-white hover:bg-gray-50 disabled:opacity-50 text-gray-700 border border-gray-200 font-medium text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-medium text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition"
          >
            <Plus className="w-4 h-4" />
            Create Promo Code
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden shadow-xs">
        <div className="p-4 border-b border-gray-200 flex items-center justify-between">
          <h3 className="font-semibold text-gray-900 text-sm tabular-nums">Active & Scheduled Promotions ({coupons.length})</h3>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50 text-gray-500 uppercase font-semibold border-b border-gray-200 text-[11px]">
              <tr>
                <th className="py-3 px-4">Coupon Code</th>
                <th className="py-3 px-4">Discount Value</th>
                <th className="py-3 px-4">Usage (Used / Max)</th>
                <th className="py-3 px-4">Expires</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {coupons.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-gray-500">
                    <div className="max-w-xs mx-auto space-y-2">
                      <div className="w-10 h-10 mx-auto rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-500">
                        <Tag className="w-5 h-5" />
                      </div>
                      <p className="font-semibold text-gray-900 text-sm">No promotional codes created yet</p>
                      <p className="text-xs text-gray-500">Click "Create Promo Code" to launch marketing campaigns.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                coupons.map((coupon) => {
                  const isExpired = Date.now() > coupon.expiresAt;
                  const isConfirming = confirmDeleteId === coupon.id;
                  return (
                    <tr key={coupon.id} className="hover:bg-gray-50">
                      <td className="py-3 px-4">
                        <div className="font-mono font-semibold text-gray-900 text-xs bg-gray-100 border border-gray-200 px-2 py-0.5 rounded-lg inline-block">
                          {coupon.code}
                        </div>
                        {coupon.description && (
                          <div className="text-[11px] text-gray-500 mt-0.5">{coupon.description}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-semibold text-emerald-700 text-xs tabular-nums">
                        {coupon.discountType === 'percent' ? `${coupon.value}% OFF` : `₹${coupon.value} FLAT OFF`}
                      </td>
                      <td className="py-3 px-4 tabular-nums">
                        <div className="font-medium text-gray-800">
                          {coupon.usedCount || 0} / {coupon.maxUses} uses
                        </div>
                        <div className="w-24 bg-gray-200 h-1.5 rounded-full mt-1 overflow-hidden">
                          <div
                            className="bg-emerald-600 h-full rounded-full"
                            style={{ width: `${Math.min(100, ((coupon.usedCount || 0) / coupon.maxUses) * 100)}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-4 text-gray-500 whitespace-nowrap tabular-nums">
                        {new Date(coupon.expiresAt).toLocaleDateString()}
                        {isExpired && <span className="block text-[10px] text-rose-600 font-semibold uppercase">Expired</span>}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                          coupon.isActive && !isExpired
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-gray-100 text-gray-600 border-gray-200'
                        }`}>
                          {coupon.isActive && !isExpired ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => handleToggleCoupon(coupon)}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 cursor-pointer"
                        >
                          {coupon.isActive ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCoupon(coupon)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer border inline-flex items-center gap-1 ${
                            isConfirming
                              ? 'bg-red-600 text-white border-red-600'
                              : 'text-red-600 hover:bg-red-50 border-red-200 bg-white'
                          }`}
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>{isConfirming ? 'Confirm' : 'Delete'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {hasMoreCoupons && (
          <div className="p-4 border-t border-gray-100 bg-gray-50 flex items-center justify-between gap-3">
            <span className="text-xs text-gray-500">
              Showing {coupons.length} loaded coupon{coupons.length === 1 ? '' : 's'} (50 per page)
            </span>
            <button
              type="button"
              disabled={isLoadingMoreCoupons}
              onClick={() => loadCouponsPage(false)}
              className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer"
            >
              {isLoadingMoreCoupons ? 'Loading...' : 'Load More (50)'}
            </button>
          </div>
        )}
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-lg max-w-md w-full p-6 space-y-4 shadow-lg border border-gray-200">
            <div className="flex justify-between items-center border-b border-gray-200 pb-3">
              <h3 className="font-semibold text-gray-900 text-base">Generate Discount Coupon Code</h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="text-gray-400 hover:text-gray-600 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateCoupon} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Coupon Code *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. VIPSELLER20"
                  value={newCoupon.code}
                  onChange={(e) => setNewCoupon(prev => ({ ...prev, code: e.target.value.toUpperCase() }))}
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs font-mono font-semibold outline-none uppercase focus:ring-2 focus:ring-gray-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Discount Type</label>
                  <select
                    value={newCoupon.discountType}
                    onChange={(e: any) => setNewCoupon(prev => ({ ...prev, discountType: e.target.value }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none"
                  >
                    <option value="percent">Percentage (%) Off</option>
                    <option value="flat">Flat Amount (₹) Off</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Discount Value</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={newCoupon.value}
                    onChange={(e) => setNewCoupon(prev => ({ ...prev, value: parseInt(e.target.value) || 0 }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs font-semibold tabular-nums outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Max Redemptions</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={newCoupon.maxUses}
                    onChange={(e) => setNewCoupon(prev => ({ ...prev, maxUses: parseInt(e.target.value) || 1 }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs tabular-nums outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Validity (Days)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={newCoupon.daysValid}
                    onChange={(e) => setNewCoupon(prev => ({ ...prev, daysValid: parseInt(e.target.value) || 30 }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs tabular-nums outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Internal Description / Campaign</label>
                <input
                  type="text"
                  placeholder="e.g. Festive seller commission waiver"
                  value={newCoupon.description}
                  onChange={(e) => setNewCoupon(prev => ({ ...prev, description: e.target.value }))}
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-gray-200">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-200 hover:bg-gray-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg cursor-pointer"
                >
                  Launch Promo Code
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
