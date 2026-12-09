import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCheck,
  Gavel,
  Heart,
  Megaphone,
  MessageCircle,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Trophy,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  db,
  collection,
  doc,
  query,
  orderBy,
  limit,
  startAfter,
  getDocs,
  updateDoc,
  deleteDoc,
} from '../firebase';
import { authFetch } from '../utils/apiClient';
import { AppNotification, User } from '../types';

interface NotificationCenterViewProps {
  currentUser: User | null;
  liveNotifications: AppNotification[];
  onBack: () => void;
  onOpenNotification: (notif: AppNotification) => void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
  onRefreshNotifications?: () => Promise<void> | void;
}

type NotificationTab = 'new' | 'seen';

function formatCompactTimeAgo(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
  if (diffSec < 45) return 'Just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  const wk = Math.floor(day / 7);
  return `${wk}w`;
}

function getBucketLabel(ts: number): 'Today' | 'Yesterday' | 'Last 7 days' | 'Older' {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfSevenDays = startOfToday - 7 * 24 * 60 * 60 * 1000;

  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfYesterday) return 'Yesterday';
  if (ts >= startOfSevenDays) return 'Last 7 days';
  return 'Older';
}

function getTypeStyle(type: string, severity?: string): {
  icon: React.ReactNode;
  badgeBg: string;
  circleBg: string;
} {
  switch (type) {
    case 'new_bid':
    case 'bid_placed':
    case 'upcoming_bid':
      return {
        icon: <Gavel className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'outbid':
    case 'priority_shifted':
      return {
        icon: <TrendingUp className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-amber-600',
        circleBg: 'bg-amber-100 text-amber-700',
      };
    case 'highest_bidder':
    case 'auction_won':
      return {
        icon: <Trophy className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'auction_lost':
    case 'auction_ended_unsold':
      return {
        icon: <XCircle className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-slate-600',
        circleBg: 'bg-slate-100 text-slate-700',
      };
    case 'auction_started':
    case 'auction_start':
    case 'auction_live':
      return {
        icon: <Radio className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-red-600',
        circleBg: 'bg-red-100 text-red-700',
      };
    case 'auction_ended_sold':
    case 'listing_approved':
    case 'vehicle_listed':
    case 'direct_sale_listed':
      return {
        icon: <Sparkles className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'new_participant':
      return {
        icon: <Users className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-blue-600',
        circleBg: 'bg-blue-100 text-blue-700',
      };
    case 'like_saved':
      return {
        icon: <Heart className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-rose-600',
        circleBg: 'bg-rose-100 text-rose-700',
      };
    case 'new_subscriber':
    case 'follower':
      return {
        icon: <UserPlus className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-indigo-600',
        circleBg: 'bg-indigo-100 text-indigo-700',
      };
    case 'new_message':
    case 'deal_reply_submitted':
      return {
        icon: <MessageCircle className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-sky-600',
        circleBg: 'bg-sky-100 text-sky-700',
      };
    case 'deal_fee_paid':
    case 'deal_assurance_paid':
    case 'deal_assurance_fee_due':
      return {
        icon: <ShieldCheck className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'deal_cancel_request':
    case 'deal_mutual_cancel_request':
    case 'deal_cancelled':
    case 'deal_cancelled_mutual':
    case 'deal_under_review':
      return {
        icon: <ShieldAlert className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-amber-600',
        circleBg: 'bg-amber-100 text-amber-700',
      };
    case 'deal_refund':
    case 'wallet_deposit':
    case 'fund_transfer':
      return {
        icon: <Wallet className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'profile_updated':
    case 'profile_image_updated':
      return {
        icon: <UserCheck className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-slate-700',
        circleBg: 'bg-slate-100 text-slate-700',
      };
    case 'verification_approved':
      return {
        icon: <ShieldCheck className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-emerald-600',
        circleBg: 'bg-emerald-100 text-emerald-700',
      };
    case 'verification_rejected':
    case 'vehicle_blacklisted':
      return {
        icon: <AlertTriangle className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-red-600',
        circleBg: 'bg-red-100 text-red-700',
      };
    case 'admin_announcement':
    case 'announcement':
    case 'promo':
    case 'alert':
    case 'system':
      return {
        icon: <Megaphone className="w-3.5 h-3.5 text-white" />,
        badgeBg: 'bg-red-600',
        circleBg: 'bg-red-100 text-red-700',
      };
    default:
      return {
        icon: severity === 'error' ? <AlertTriangle className="w-3.5 h-3.5 text-white" /> : <Bell className="w-3.5 h-3.5 text-white" />,
        badgeBg: severity === 'error' ? 'bg-red-600' : severity === 'warning' ? 'bg-amber-600' : 'bg-slate-700',
        circleBg: severity === 'error' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-700',
      };
  }
}

export const NotificationCenterView: React.FC<NotificationCenterViewProps> = ({
  currentUser,
  liveNotifications,
  onBack,
  onOpenNotification,
  onShowToast,
  onRefreshNotifications,
}) => {
  const [activeTab, setActiveTab] = useState<NotificationTab>('new');
  const [extraItems, setExtraItems] = useState<AppNotification[]>([]);
  const [hasMore, setHasMore] = useState<boolean>(liveNotifications.length >= 30);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isMarkingAll, setIsMarkingAll] = useState(false);
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());
  const [locallySeenIds, setLocallySeenIds] = useState<Set<string>>(new Set());

  const mergedNotifications = useMemo(() => {
    const byId = new Map<string, AppNotification>();
    for (const item of [...liveNotifications, ...extraItems]) {
      if (!item?.id || deletedIds.has(item.id)) continue;
      const markedLocally = locallySeenIds.has(item.id);
      byId.set(item.id, markedLocally ? { ...item, read: true, seen: true } : item);
    }
    return Array.from(byId.values()).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }, [liveNotifications, extraItems, deletedIds, locallySeenIds]);

  const unseenCount = useMemo(
    () => mergedNotifications.filter((n) => !n.read && !n.seen).length,
    [mergedNotifications]
  );

  const filteredItems = useMemo(() => {
    return mergedNotifications.filter((n) => {
      const isSeen = Boolean(n.read || n.seen);
      return activeTab === 'new' ? !isSeen : isSeen;
    });
  }, [mergedNotifications, activeTab]);

  const groupedSections = useMemo(() => {
    const order: Array<'Today' | 'Yesterday' | 'Last 7 days' | 'Older'> = [
      'Today',
      'Yesterday',
      'Last 7 days',
      'Older',
    ];
    const buckets: Record<string, AppNotification[]> = {
      Today: [],
      Yesterday: [],
      'Last 7 days': [],
      Older: [],
    };
    for (const item of filteredItems) {
      const bucket = getBucketLabel(Number(item.createdAt || 0));
      buckets[bucket].push(item);
    }
    return order
      .map((label) => ({ label, items: buckets[label] }))
      .filter((section) => section.items.length > 0);
  }, [filteredItems]);

  const handleLoadMore = async () => {
    if (!currentUser?.id || isLoadingMore) return;
    const lastItem = mergedNotifications[mergedNotifications.length - 1];
    if (!lastItem) {
      setHasMore(false);
      return;
    }

    setIsLoadingMore(true);
    try {
      let loaded: AppNotification[] = [];
      let more = false;
      try {
        const itemsCol = collection(db, 'notifications', currentUser.id, 'items');
        const q = query(
          itemsCol,
          orderBy('createdAt', 'desc'),
          startAfter(Number(lastItem.createdAt || 0)),
          limit(30)
        );
        const snap = await getDocs(q);
        snap.forEach((d) => {
          loaded.push({ id: d.id, ...(d.data() as any) } as AppNotification);
        });
        more = snap.size >= 30;
      } catch {
        const beforeTs = Number(lastItem.createdAt || 0);
        const res = await authFetch(`/api/notifications/my?limit=30&before=${encodeURIComponent(String(beforeTs))}`);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Could not load older notifications.');
        }
        loaded = Array.isArray(data.items) ? data.items : [];
        more = Boolean(data.hasMore);
      }

      setExtraItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const next = [...prev];
        for (const item of loaded) {
          if (!seen.has(item.id)) next.push(item);
        }
        return next;
      });
      setHasMore(more);
    } catch (err: any) {
      onShowToast?.(err?.message || 'Could not load older notifications.', 'error');
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleMarkSeen = async (notif: AppNotification) => {
    if (!currentUser?.id || !notif.id || notif.read) return;
    setLocallySeenIds((prev) => new Set(prev).add(notif.id));
    try {
      await updateDoc(doc(db, 'notifications', currentUser.id, 'items', notif.id), {
        read: true,
        readAt: Date.now(),
        seen: true,
        seenAt: Date.now(),
      });
    } catch {
      await authFetch('/api/notifications/mark-seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: notif.id }),
      }).catch(() => {});
    }
    void onRefreshNotifications?.();
  };

  const handleMarkAllSeen = async () => {
    if (!currentUser?.id || unseenCount === 0 || isMarkingAll) return;
    setIsMarkingAll(true);
    const unseenIds = mergedNotifications.filter((n) => !n.read).map((n) => n.id);
    setLocallySeenIds((prev) => {
      const next = new Set(prev);
      unseenIds.forEach((id) => next.add(id));
      return next;
    });
    try {
      const res = await authFetch('/api/notifications/mark-all-seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error('Failed marking all as seen');
      onShowToast?.('All notifications marked as seen.', 'info');
      void onRefreshNotifications?.();
    } catch (err: any) {
      onShowToast?.(err?.message || 'Could not mark notifications as seen.', 'error');
    } finally {
      setIsMarkingAll(false);
    }
  };

  const handleDeleteRow = async (e: React.MouseEvent, notif: AppNotification) => {
    e.stopPropagation();
    if (!currentUser?.id || !notif.id) return;
    setDeletedIds((prev) => new Set(prev).add(notif.id));
    try {
      try {
        await deleteDoc(doc(db, 'notifications', currentUser.id, 'items', notif.id));
      } catch {
        const res = await authFetch(`/api/notifications/${encodeURIComponent(notif.id)}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error('Could not delete notification.');
      }
      void onRefreshNotifications?.();
    } catch (err: any) {
      setDeletedIds((prev) => {
        const next = new Set(prev);
        next.delete(notif.id);
        return next;
      });
      onShowToast?.(err?.message || 'Could not delete notification.', 'error');
    }
  };

  const renderMessageWithBoldActor = (notif: AppNotification) => {
    const actorHandle = notif.actorUsername ? `@${notif.actorUsername}` : '';
    const msg = String(notif.message || '');
    if (actorHandle && msg.includes(actorHandle)) {
      const idx = msg.indexOf(actorHandle);
      const before = msg.slice(0, idx);
      const after = msg.slice(idx + actorHandle.length);
      return (
        <>
          {before}
          <span className="font-bold text-slate-900">{actorHandle}</span>
          {after}
        </>
      );
    }
    if (notif.title && notif.type === 'toast') {
      return (
        <>
          <span className="font-bold text-slate-900">{notif.title}: </span>
          {msg}
        </>
      );
    }
    return msg;
  };

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-4 sm:py-6 pb-28">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition cursor-pointer"
            aria-label="Go back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Notifications</h1>
            <p className="text-xs text-slate-500">Activity from your bids, deals &amp; account (kept 60 days)</p>
          </div>
        </div>

        {unseenCount > 0 && (
          <button
            type="button"
            disabled={isMarkingAll}
            onClick={handleMarkAllSeen}
            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-black disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
          >
            {isMarkingAll ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCheck className="w-3.5 h-3.5" />
            )}
            <span>Mark all as seen</span>
          </button>
        )}
      </div>

      {/* Tabs: New / Seen */}
      <div className="bg-slate-100 p-1 rounded-2xl grid grid-cols-2 gap-1 mb-5">
        <button
          type="button"
          onClick={() => setActiveTab('new')}
          className={`py-2 px-3 rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer ${
            activeTab === 'new'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <span>New</span>
          {unseenCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold tabular-nums leading-none">
              {unseenCount > 99 ? '99+' : unseenCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('seen')}
          className={`py-2 px-3 rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer ${
            activeTab === 'seen'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <span>Seen</span>
        </button>
      </div>

      {/* Notification List */}
      {groupedSections.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
            <Bell className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-slate-900 mb-1">
            {activeTab === 'new' ? 'You are all caught up' : 'No seen notifications yet'}
          </p>
          <p className="text-xs text-slate-500">
            {activeTab === 'new'
              ? 'New bid updates, messages, deal alerts and account notices will appear here.'
              : 'Notifications you have opened or marked as seen will appear here for 60 days.'}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedSections.map((section) => (
            <div key={section.label}>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 px-1 mb-2">
                {section.label}
              </h2>
              <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden shadow-xs">
                {section.items.map((notif) => {
                  const style = getTypeStyle(notif.type, notif.severity);
                  const isUnseen = !notif.read && !notif.seen;
                  const leftImage = notif.actorAvatar || notif.vehicleImage || '';

                  return (
                    <div
                      key={notif.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        void handleMarkSeen(notif);
                        onOpenNotification(notif);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void handleMarkSeen(notif);
                          onOpenNotification(notif);
                        }
                      }}
                      className={`group flex items-center gap-3 px-3.5 py-3 transition cursor-pointer ${
                        isUnseen ? 'bg-red-50/35 hover:bg-red-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      {/* Left round avatar or icon + tiny type badge */}
                      <div className="relative shrink-0">
                        {leftImage ? (
                          <img
                            src={leftImage}
                            alt={notif.actorUsername || notif.vehicleTitle || 'Activity'}
                            referrerPolicy="no-referrer"
                            className="w-11 h-11 rounded-full object-cover border border-slate-200"
                          />
                        ) : (
                          <div
                            className={`w-11 h-11 rounded-full flex items-center justify-center ${style.circleBg}`}
                          >
                            {style.icon}
                          </div>
                        )}
                        <span
                          className={`absolute -bottom-0.5 -end-0.5 w-5 h-5 rounded-full flex items-center justify-center ring-2 ring-white ${style.badgeBg}`}
                        >
                          {style.icon}
                        </span>
                      </div>

                      {/* Middle text */}
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] text-slate-700 leading-snug line-clamp-2">
                          {renderMessageWithBoldActor(notif)}
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400 font-medium">
                          <span className="tabular-nums">{formatCompactTimeAgo(notif.createdAt)}</span>
                          {notif.count && notif.count > 1 && (
                            <span className="text-slate-500 font-semibold">· {notif.count} bids</span>
                          )}
                          {notif.title && notif.type !== 'toast' && (
                            <span className="truncate text-slate-400">· {notif.title}</span>
                          )}
                        </div>
                      </div>

                      {/* Right vehicle thumbnail + unseen dot + delete button */}
                      <div className="flex items-center gap-2 shrink-0">
                        {notif.vehicleImage && (
                          <img
                            src={notif.vehicleImage}
                            alt={notif.vehicleTitle || 'Vehicle'}
                            referrerPolicy="no-referrer"
                            className="w-11 h-11 rounded-lg object-cover border border-slate-200 bg-slate-100"
                          />
                        )}
                        {isUnseen && (
                          <span
                            className="w-2.5 h-2.5 rounded-full bg-red-600 shrink-0"
                            aria-label="Unseen"
                          />
                        )}
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteRow(e, notif)}
                          aria-label="Delete notification"
                          title="Delete notification"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Load More (30 per page) */}
      {(hasMore || mergedNotifications.length >= 30) && (
        <div className="mt-5 flex justify-center">
          {hasMore ? (
            <button
              type="button"
              disabled={isLoadingMore}
              onClick={handleLoadMore}
              className="px-5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-800 shadow-xs transition cursor-pointer"
            >
              {isLoadingMore ? 'Loading...' : 'Load more'}
            </button>
          ) : (
            <p className="text-xs text-slate-400">End of notifications</p>
          )}
        </div>
      )}
    </div>
  );
};
