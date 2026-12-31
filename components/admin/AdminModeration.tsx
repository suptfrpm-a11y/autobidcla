import React, { useState, useEffect, useRef } from 'react';
import { ShieldAlert, RefreshCw, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { db, updateDoc, doc } from '../../firebase';
import { ModerationReport, User, Vehicle } from '../../types';
import { logAdminAction } from './adminAuditHelper';
import { authFetch } from '../../utils/apiClient';
import {
  ADMIN_PAGE_SIZE,
  fetchCollectionPage,
  mergeUniqueById,
  getAdminCollectionCache,
  setAdminCollectionCache,
  updateAdminCollectionCacheItems,
  clearAdminCollectionCache
} from '../../utils/adminPagination';

interface AdminModerationProps {
  currentUser: User;
  vehicles: Vehicle[];
}

export const AdminModeration: React.FC<AdminModerationProps> = ({ currentUser }) => {
  const cachedReports = getAdminCollectionCache<ModerationReport>('admin_moderation_reports');
  const [reports, setReports] = useState<ModerationReport[]>(() => cachedReports?.items || []);
  const [hasMoreReports, setHasMoreReports] = useState<boolean>(() => cachedReports?.hasMore ?? true);
  const [isLoadingMoreReports, setIsLoadingMoreReports] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const lastDocRef = useRef<any>(cachedReports?.lastDoc ?? null);
  const orderByRef = useRef<boolean>(cachedReports?.usedOrderBy ?? true);

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'actioned'>('pending');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadReportsPage = async (reset = false, options?: { forceRefresh?: boolean }) => {
    if (reset && !options?.forceRefresh) {
      const cached = getAdminCollectionCache<ModerationReport>('admin_moderation_reports');
      if (cached) {
        lastDocRef.current = cached.lastDoc;
        orderByRef.current = cached.usedOrderBy;
        setReports(cached.items);
        setHasMoreReports(cached.hasMore);
        return;
      }
    }
    if (isLoadingMoreReports && !reset) return;
    setIsLoadingMoreReports(true);
    try {
      const cursor = reset ? null : lastDocRef.current;
      const res = await fetchCollectionPage<ModerationReport>('moderation_reports', {
        orderByField: 'createdAt',
        orderDirection: 'desc',
        pageSize: ADMIN_PAGE_SIZE,
        cursor,
        canOrderBy: orderByRef.current,
      });
      orderByRef.current = res.usedOrderBy;
      lastDocRef.current = res.lastDoc;
      setHasMoreReports(res.hasMore);

      const nextList = (reset ? res.items : mergeUniqueById(reports, res.items))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      setReports(nextList);
      setAdminCollectionCache('admin_moderation_reports', {
        items: nextList,
        lastDoc: res.lastDoc,
        hasMore: res.hasMore,
        usedOrderBy: res.usedOrderBy,
        loadedAt: Date.now(),
      });
    } catch (err) {
      console.warn('Moderation reports fetch error:', err);
    } finally {
      setIsLoadingMoreReports(false);
    }
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      clearAdminCollectionCache('admin_moderation_reports');
      await loadReportsPage(true, { forceRefresh: true });
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    void loadReportsPage(true);
  }, []);

  const handleDismissReport = async (report: ModerationReport) => {
    setErrorMsg(null);
    try {
      await updateDoc(doc(db, 'moderation_reports', report.id), {
        status: 'dismissed',
        reviewedBy: currentUser.email,
        actionTaken: 'Dismissed as false report'
      });
      setReports(prev => {
        const next = prev.map(r => r.id === report.id ? {
          ...r,
          status: 'dismissed' as const,
          reviewedBy: currentUser.email,
          actionTaken: 'Dismissed as false report'
        } : r);
        updateAdminCollectionCacheItems<ModerationReport>('admin_moderation_reports', () => next);
        return next;
      });
      await logAdminAction(currentUser, 'DISMISS_REPORT', 'moderation_reports', report.id, `Dismissed report against ${report.targetType} ${report.targetId}`);
    } catch (err: any) {
      setErrorMsg('Failed to dismiss report: ' + err.message);
    }
  };

  const handleBlacklistVehicle = async (report: ModerationReport) => {
    setErrorMsg(null);
    try {
      await updateDoc(doc(db, 'vehicles', report.targetId), {
        isBlacklisted: true,
        status: 'Ended'
      });
      void authFetch(`/api/auctions/${report.targetId}/sync`, { method: 'POST' }).catch(() => {});
      updateAdminCollectionCacheItems<Vehicle>('admin_vehicles', prev => prev.map(v => v.id === report.targetId ? { ...v, isBlacklisted: true, status: 'Ended' as any } : v));
      await updateDoc(doc(db, 'moderation_reports', report.id), {
        status: 'actioned',
        reviewedBy: currentUser.email,
        actionTaken: 'Vehicle Blacklisted & De-listed'
      });
      setReports(prev => {
        const next = prev.map(r => r.id === report.id ? {
          ...r,
          status: 'actioned' as const,
          reviewedBy: currentUser.email,
          actionTaken: 'Vehicle Blacklisted & De-listed'
        } : r);
        updateAdminCollectionCacheItems<ModerationReport>('admin_moderation_reports', () => next);
        return next;
      });
      await logAdminAction(
        currentUser,
        'BLACKLIST_VEHICLE',
        'vehicles',
        report.targetId,
        `Blacklisted vehicle "${report.targetTitle}" following report: ${report.reason}`
      );
    } catch (err: any) {
      setErrorMsg('Error blacklisting vehicle: ' + err.message);
    }
  };

  const handleActionNonVehicleReport = async (report: ModerationReport) => {
    setErrorMsg(null);
    const actionTaken = report.targetType === 'user' ? 'User report reviewed & escalated' : 'Report actioned';
    try {
      await updateDoc(doc(db, 'moderation_reports', report.id), {
        status: 'actioned',
        reviewedBy: currentUser.email,
        actionTaken
      });
      setReports(prev => {
        const next = prev.map(r => r.id === report.id ? {
          ...r,
          status: 'actioned' as const,
          reviewedBy: currentUser.email,
          actionTaken
        } : r);
        updateAdminCollectionCacheItems<ModerationReport>('admin_moderation_reports', () => next);
        return next;
      });
      await logAdminAction(
        currentUser,
        'ACTION_REPORT',
        'moderation_reports',
        report.id,
        `Actioned ${report.targetType} report against ${report.targetTitle}: ${report.reason}`
      );
    } catch (err: any) {
      setErrorMsg('Failed to action report: ' + err.message);
    }
  };

  const filteredReports = reports.filter(r => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'pending') return r.status === 'pending';
    return r.status === 'actioned' || r.status === 'dismissed';
  });

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-3.5 bg-red-50 border border-red-200 text-red-800 rounded-lg text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{errorMsg}</span>
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-lg border border-gray-200 shadow-xs">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-700 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Content Moderation & Fraud Shield</h2>
            <p className="text-xs text-gray-500 mt-1">
              Review user-reported listings, odometer discrepancies, and flagged marketplace items.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isRefreshing || isLoadingMoreReports}
            onClick={handleRefresh}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-white text-gray-700 border-gray-200 hover:bg-gray-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('pending')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer tabular-nums ${
              statusFilter === 'pending'
                ? 'bg-red-600 text-white border-red-600'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}
          >
            Pending Queue ({reports.filter(r => r.status === 'pending').length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer tabular-nums ${
              statusFilter === 'all'
                ? 'bg-gray-900 text-white border-gray-900'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}
          >
            All Reports ({reports.length})
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden shadow-xs">
        {filteredReports.length === 0 ? (
          <div className="py-16 text-center text-gray-500 space-y-2">
            <div className="w-10 h-10 mx-auto rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <h4 className="font-semibold text-gray-900 text-sm">Moderation Queue Clear</h4>
            <p className="text-xs text-gray-500 max-w-sm mx-auto">
              No flagged listings or user reports require attention at this time.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {filteredReports.map((report) => (
              <div key={report.id} className="p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 hover:bg-gray-50 transition-colors">
                <div className="space-y-1.5 max-w-xl">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-lg text-[11px] font-medium bg-red-50 text-red-700 border border-red-200">
                      {report.targetType} Flagged
                    </span>
                    <span className="text-xs text-gray-500 tabular-nums">
                      Reported {new Date(report.createdAt).toLocaleDateString()}
                    </span>
                    {report.status !== 'pending' && (
                      <span className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                        report.status === 'actioned'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-gray-100 text-gray-600 border-gray-200'
                      }`}>
                        {report.status.toUpperCase()}
                      </span>
                    )}
                  </div>

                  <h4 className="font-semibold text-gray-900 text-sm">{report.targetTitle}</h4>
                  <div className="text-xs text-gray-700">
                    <strong className="text-gray-900">Reason:</strong> {report.reason}
                  </div>
                  {report.details && (
                    <p className="text-xs text-gray-600 bg-gray-50 p-2.5 rounded-lg border border-gray-200">
                      "{report.details}"
                    </p>
                  )}
                  {report.actionTaken && (
                    <div className="text-xs font-medium text-emerald-700">
                      Action taken: {report.actionTaken} (by {report.reviewedBy})
                    </div>
                  )}
                </div>

                {report.status === 'pending' && (
                  <div className="flex items-center gap-2 w-full md:w-auto justify-end shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDismissReport(report)}
                      className="px-3 py-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 text-xs font-medium rounded-lg cursor-pointer"
                    >
                      Dismiss
                    </button>
                    {report.targetType === 'vehicle' ? (
                      <button
                        type="button"
                        onClick={() => handleBlacklistVehicle(report)}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg cursor-pointer"
                      >
                        Blacklist Listing
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleActionNonVehicleReport(report)}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg cursor-pointer"
                      >
                        Mark Actioned
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {hasMoreReports && (
          <div className="p-4 border-t border-gray-100 bg-gray-50 flex items-center justify-between gap-3">
            <span className="text-xs text-gray-500">
              Showing {reports.length} loaded report{reports.length === 1 ? '' : 's'} (50 per page)
            </span>
            <button
              type="button"
              disabled={isLoadingMoreReports}
              onClick={() => loadReportsPage(false)}
              className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer"
            >
              {isLoadingMoreReports ? 'Loading...' : 'Load More (50)'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
