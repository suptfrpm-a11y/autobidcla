import React, { useState, useEffect, useMemo } from 'react';
import {
  Gavel,
  RefreshCw,
  ShieldCheck,
  ExternalLink,
  Loader2,
  Trophy,
  AlertTriangle,
  Handshake
} from 'lucide-react';
import {
  db,
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  documentId
} from '../firebase';
import { Deal, User, UserParticipation, Vehicle, VehicleStatus } from '../types';
import { getServerNow } from '../utils/serverClock';
import { authFetch } from '../utils/apiClient';
import { getDealStatusLabel } from './DealAssuranceModalBanner';

interface ParticipatedViewProps {
  currentUser: User;
  deals: Deal[];
  onSelectVehicle: (vehicle: Vehicle) => void;
  onOpenDeal: (deal: Deal) => void;
}

type ParticipatedTab = 'won' | 'lost' | 'compromised';

type ParticipationStatusKind =
  | 'leading'
  | 'outbid'
  | 'won'
  | 'lost'
  | 'deal active'
  | 'compromised'
  | 'cancelled';

export const ParticipatedView: React.FC<ParticipatedViewProps> = ({
  currentUser,
  deals,
  onSelectVehicle,
  onOpenDeal,
}) => {
  const [activeTab, setActiveTab] = useState<ParticipatedTab>('won');
  const [items, setItems] = useState<UserParticipation[]>([]);
  const [vehicleMap, setVehicleMap] = useState<Record<string, Vehicle>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [error, setError] = useState<string>('');

  // Server-paginated Compromised deals (covers both buyer & seller roles, limit 50)
  const [compromisedDeals, setCompromisedDeals] = useState<Deal[]>([]);
  const [loadingCompromised, setLoadingCompromised] = useState<boolean>(false);
  const [loadingMoreCompromised, setLoadingMoreCompromised] = useState<boolean>(false);
  const [compromisedHasMore, setCompromisedHasMore] = useState<boolean>(false);
  const [compromisedCursor, setCompromisedCursor] = useState<string | null>(null);

  const fetchVehiclesByIds = async (vehicleIds: string[]) => {
    const uniqueMissing = Array.from(new Set(vehicleIds.filter((id) => id && !vehicleMap[id])));
    if (uniqueMissing.length === 0) return;

    const nextMap: Record<string, Vehicle> = {};
    for (let i = 0; i < uniqueMissing.length; i += 10) {
      const chunk = uniqueMissing.slice(i, i + 10);
      try {
        const snap = await getDocs(
          query(collection(db, 'vehicles'), where(documentId(), 'in', chunk))
        );
        snap.forEach((d) => {
          nextMap[d.id] = { id: d.id, ...(d.data() || {}) } as Vehicle;
        });
      } catch {
        // Ignore transient single-chunk read errors
      }
    }
    if (Object.keys(nextMap).length > 0) {
      setVehicleMap((prev) => ({ ...prev, ...nextMap }));
    }
  };

  const loadCompromisedDeals = async (reset = false, cursorArg?: string | null) => {
    if (!currentUser?.id) return;
    if (reset) {
      setLoadingCompromised(true);
    } else {
      if (loadingMoreCompromised || !compromisedHasMore) return;
      setLoadingMoreCompromised(true);
    }
    try {
      const params = new URLSearchParams({
        status: 'cancelled_mutual',
        limit: '50',
      });
      if (!reset && cursorArg) {
        params.set('cursor', cursorArg);
      }
      const res = await authFetch(`/api/deals/my?${params.toString()}`);
      const data = await res.json();
      if (res.ok && data?.success) {
        const fetched: Deal[] = Array.isArray(data.deals) ? data.deals : [];
        setCompromisedDeals((prev) => {
          if (reset) return fetched;
          const map = new Map<string, Deal>();
          prev.forEach((d) => map.set(d.vehicleId || d.id, d));
          fetched.forEach((d) => map.set(d.vehicleId || d.id, d));
          return Array.from(map.values());
        });
        setCompromisedHasMore(Boolean(data.hasMore));
        setCompromisedCursor(data.nextCursor || null);
        await fetchVehiclesByIds(fetched.map((d) => d.vehicleId));
      }
    } catch {
      // Non-blocking fallback to deals prop
    } finally {
      setLoadingCompromised(false);
      setLoadingMoreCompromised(false);
    }
  };

  const loadPage = async (reset = false) => {
    if (!currentUser?.id) return;
    if (reset) {
      setLoading(true);
      setError('');
    } else {
      if (loadingMore || !hasMore) return;
      setLoadingMore(true);
    }

    try {
      const baseRef = collection(db, 'users', currentUser.id, 'participations');
      const q = reset || !lastDoc
        ? query(baseRef, orderBy('lastBidAt', 'desc'), limit(50))
        : query(baseRef, orderBy('lastBidAt', 'desc'), startAfter(lastDoc), limit(50));

      const snap = await getDocs(q);
      let rows: UserParticipation[] = snap.docs.map((d) => ({
        vehicleId: d.id,
        ...(d.data() || {}),
      })) as UserParticipation[];

      // Legacy fallback on initial empty subcollection: bounded single query of newest 50 user bids
      if (reset && rows.length === 0) {
        const legacySnap = await getDocs(
          query(collection(db, 'bids'), where('userId', '==', currentUser.id), limit(50))
        );
        const byVehicle = new Map<string, UserParticipation>();
        legacySnap.docs.forEach((bDoc) => {
          const b = bDoc.data() || {};
          const vid = String(b.vehicleId || '');
          if (!vid) return;
          const prev = byVehicle.get(vid);
          const amt = Number(b.amount || 0);
          const ts = Number(b.timestamp || 0);
          if (!prev) {
            byVehicle.set(vid, {
              vehicleId: vid,
              userId: currentUser.id,
              highestBid: amt,
              lastBidAt: ts,
              bidCount: 1,
            });
          } else {
            byVehicle.set(vid, {
              ...prev,
              highestBid: Math.max(prev.highestBid, amt),
              lastBidAt: Math.max(prev.lastBidAt, ts),
              bidCount: prev.bidCount + 1,
            });
          }
        });
        rows = Array.from(byVehicle.values()).sort((a, b) => b.lastBidAt - a.lastBidAt);
        setHasMore(false);
        setLastDoc(null);
      } else {
        setLastDoc(snap.docs[snap.docs.length - 1] || null);
        setHasMore(snap.docs.length === 50);
      }

      if (reset) {
        setItems(rows);
      } else {
        setItems((prev) => {
          const map = new Map<string, UserParticipation>();
          prev.forEach((r) => map.set(r.vehicleId, r));
          rows.forEach((r) => map.set(r.vehicleId, r));
          return Array.from(map.values()).sort((a, b) => b.lastBidAt - a.lastBidAt);
        });
      }

      await fetchVehiclesByIds(rows.map((r) => r.vehicleId));
    } catch (err: any) {
      setError(err?.message || 'Failed to load participated auctions.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadPage(true);
    void loadCompromisedDeals(true);
  }, [currentUser?.id]);

  // Also fetch vehicle docs for any newly updated deals passed via prop
  useEffect(() => {
    const dealVehicleIds = deals.map((d) => d.vehicleId).filter(Boolean);
    if (dealVehicleIds.length > 0) {
      void fetchVehiclesByIds(dealVehicleIds);
    }
  }, [deals.length]);

  const dealByVehicleId = useMemo(() => {
    const map = new Map<string, Deal>();
    compromisedDeals.forEach((d) => map.set(d.vehicleId || d.id, d));
    deals.forEach((d) => map.set(d.vehicleId || d.id, d));
    return map;
  }, [deals, compromisedDeals]);

  const computeStatus = (
    item: UserParticipation,
    vehicle?: Vehicle,
    deal?: Deal
  ): { kind: ParticipationStatusKind; label: string; tone: string } => {
    if (
      deal?.status === 'cancelled_mutual' ||
      vehicle?.isCompromised ||
      vehicle?.dealStatus === 'cancelled_mutual' ||
      (item as any).isCompromised ||
      (item as any).dealStatus === 'cancelled_mutual'
    ) {
      return {
        kind: 'compromised',
        label: 'Compromised',
        tone: 'bg-amber-50 text-amber-900 border-amber-200',
      };
    }

    if (deal) {
      if (['cancelled_buyer', 'cancelled_seller'].includes(deal.status)) {
        const badge = getDealStatusLabel(deal.status);
        return {
          kind: 'cancelled',
          label: badge.text,
          tone: badge.tone,
        };
      }
      if (deal.status === 'active' || deal.status === 'awaiting_fees' || deal.status === 'under_review') {
        return {
          kind: 'won',
          label: deal.status === 'under_review' ? 'Won · Under Review' : 'Won',
          tone: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        };
      }
      if (deal.status === 'completed') {
        return {
          kind: 'won',
          label: 'Won · Completed',
          tone: 'bg-emerald-100 text-emerald-900 border-emerald-300',
        };
      }
    }

    const now = getServerNow();
    const ended =
      !vehicle ||
      vehicle.status === VehicleStatus.SOLD ||
      (vehicle.status as string) === 'Sold' ||
      (vehicle.status as string) === 'Ended' ||
      Boolean(vehicle.isConcluded) ||
      (Number(vehicle.endTime || 0) > 0 && Number(vehicle.endTime) <= now);

    const isWinnerOrLeader = vehicle?.winningUserId === currentUser.id;
    if (ended) {
      if (isWinnerOrLeader) {
        return {
          kind: 'won',
          label: 'Won',
          tone: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        };
      }
      return {
        kind: 'lost',
        label: 'Lost',
        tone: 'bg-gray-100 text-gray-700 border-gray-300',
      };
    }

    if (isWinnerOrLeader) {
      return {
        kind: 'leading',
        label: 'Leading',
        tone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    }
    return {
      kind: 'outbid',
      label: 'Outbid',
      tone: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  };

  // Build Won, Lost, and Compromised lists
  const { wonRows, lostRows, compromisedRows } = useMemo(() => {
    const won: Array<{ item: UserParticipation; vehicle?: Vehicle; deal?: Deal; status: ReturnType<typeof computeStatus> }> = [];
    const lost: Array<{ item: UserParticipation; vehicle?: Vehicle; deal?: Deal; status: ReturnType<typeof computeStatus> }> = [];
    const compMap = new Map<string, { vehicleId: string; title: string; image: string; price: number; highestBid?: number; timestamp: number; vehicle?: Vehicle; deal?: Deal }>();

    items.forEach((item) => {
      const vehicle = vehicleMap[item.vehicleId];
      const deal = dealByVehicleId.get(item.vehicleId);
      const status = computeStatus(item, vehicle, deal);

      if (status.kind === 'compromised') {
        compMap.set(item.vehicleId, {
          vehicleId: item.vehicleId,
          title: vehicle
            ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`
            : deal?.vehicleTitle || item.vehicleTitle || `Vehicle ${item.vehicleId.slice(0, 8)}`,
          image:
            vehicle?.images?.[vehicle.coverImageIndex || 0] ||
            deal?.vehicleImage ||
            item.vehicleImage ||
            `https://picsum.photos/seed/${item.vehicleId}/400/260`,
          price: Number(deal?.finalPrice || vehicle?.finalSoldPrice || vehicle?.currentBid || item.highestBid || 0),
          highestBid: item.highestBid,
          timestamp: Number(deal?.resolvedAt || deal?.updatedAt || item.lastBidAt || 0),
          vehicle,
          deal,
        });
        return;
      }

      if (status.kind === 'won' || status.kind === 'leading' || status.kind === 'deal active') {
        won.push({ item, vehicle, deal, status });
      } else {
        lost.push({ item, vehicle, deal, status });
      }
    });

    // Also include seller/buyer compromised deals from dealByVehicleId
    dealByVehicleId.forEach((d: Deal) => {
      if (d.status !== 'cancelled_mutual') return;
      const vid = d.vehicleId || d.id;
      if (compMap.has(vid)) return;
      const vehicle = vehicleMap[vid];
      compMap.set(vid, {
        vehicleId: vid,
        title: vehicle
          ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`
          : d.vehicleTitle || `Vehicle ${vid.slice(0, 8)}`,
        image:
          vehicle?.images?.[vehicle.coverImageIndex || 0] ||
          d.vehicleImage ||
          `https://picsum.photos/seed/${vid}/400/260`,
        price: Number(d.finalPrice || vehicle?.finalSoldPrice || vehicle?.currentBid || 0),
        timestamp: Number(d.resolvedAt || d.updatedAt || d.createdAt || 0),
        vehicle,
        deal: d,
      });
    });

    const compList = Array.from(compMap.values()).sort((a, b) => b.timestamp - a.timestamp);
    return { wonRows: won, lostRows: lost, compromisedRows: compList };
  }, [items, vehicleMap, dealByVehicleId, currentUser.id]);

  const handleRefreshAll = () => {
    void loadPage(true);
    void loadCompromisedDeals(true);
  };

  const activeParticipationRows = activeTab === 'won' ? wonRows : lostRows;

  return (
    <div className="space-y-4 mt-3">
      <div className="bg-white border border-gray-200 rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-red-50 border border-red-200 text-red-600 flex items-center justify-center shrink-0">
              <Gavel className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900">Participated Auctions & Bids</h3>
              <p className="text-xs text-gray-500">
                Track won auctions, outbid/lost auctions, and mutually cancelled Compromised deals.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading || loadingCompromised}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-gray-50 hover:bg-gray-100 text-xs font-semibold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || loadingCompromised ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* 3 Required Tabs: Won, Lost, Compromised */}
        <div className="flex items-center gap-2 border-t border-gray-100 pt-3">
          <button
            type="button"
            onClick={() => setActiveTab('won')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              activeTab === 'won'
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200'
            }`}
          >
            Won ({wonRows.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('lost')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              activeTab === 'lost'
                ? 'bg-gray-900 text-white border-gray-900'
                : 'bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200'
            }`}
          >
            Lost ({lostRows.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('compromised')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              activeTab === 'compromised'
                ? 'bg-amber-700 text-white border-amber-700'
                : 'bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200'
            }`}
          >
            Compromised ({compromisedRows.length})
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {activeTab === 'compromised' ? (
        loadingCompromised ? (
          <div className="py-12 text-center text-xs text-gray-500 space-y-2 bg-white border border-gray-200 rounded-lg">
            <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-400" />
            <p>Loading Compromised deals...</p>
          </div>
        ) : compromisedRows.length === 0 ? (
          <div className="py-12 text-center bg-white border border-dashed border-gray-200 rounded-lg px-4 space-y-2">
            <Handshake className="w-8 h-8 text-gray-300 mx-auto" />
            <p className="text-sm font-semibold text-gray-800">No Compromised deals</p>
            <p className="text-xs text-gray-500">
              Auctions cancelled by mutual agreement between winner and seller appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {compromisedRows.map((row) => (
              <div
                key={row.vehicleId}
                className="bg-white border border-amber-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={row.image}
                    alt={row.title}
                    className="w-20 h-14 rounded-lg object-cover border border-gray-200 bg-gray-100 shrink-0"
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-gray-900 truncate">{row.title}</span>
                      <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded border bg-amber-50 text-amber-900 border-amber-200">
                        Compromised
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 tabular-nums">
                      <span>
                        Final Price: <strong className="text-gray-900">₹{row.price.toLocaleString('en-IN')}</strong>
                      </span>
                      {row.deal?.buyerRefunded || row.deal?.sellerRefunded ? (
                        <span className="text-emerald-700 font-medium">Protection fee refunded</span>
                      ) : (
                        <span className="text-gray-500">Mutually cancelled</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {row.deal && (
                    <button
                      type="button"
                      onClick={() => onOpenDeal(row.deal!)}
                      className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>View Deal</span>
                    </button>
                  )}
                  {row.vehicle && (
                    <button
                      type="button"
                      onClick={() => onSelectVehicle(row.vehicle!)}
                      className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>View</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}

            {compromisedHasMore && compromisedCursor && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={loadingMoreCompromised}
                  onClick={() => void loadCompromisedDeals(false, compromisedCursor)}
                  className="px-5 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {loadingMoreCompromised && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Load more</span>
                </button>
              </div>
            )}
          </div>
        )
      ) : loading ? (
        <div className="py-12 text-center text-xs text-gray-500 space-y-2 bg-white border border-gray-200 rounded-lg">
          <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-400" />
          <p>Loading participated auctions...</p>
        </div>
      ) : activeParticipationRows.length === 0 ? (
        <div className="py-12 text-center bg-white border border-dashed border-gray-200 rounded-lg px-4 space-y-2">
          <Trophy className="w-8 h-8 text-gray-300 mx-auto" />
          <p className="text-sm font-semibold text-gray-800">
            {activeTab === 'won' ? 'No won or leading auctions yet' : 'No lost auctions found'}
          </p>
          <p className="text-xs text-gray-500">
            {items.length === 0
              ? 'Place a bid or pre-bid on any vehicle and it will appear here.'
              : 'Switch tabs or click Load more to inspect earlier bids.'}
          </p>
          {hasMore && (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadPage(false)}
              className="mt-2 px-4 py-1.5 rounded-lg border border-gray-200 bg-gray-50 hover:bg-gray-100 text-xs font-semibold text-gray-800 cursor-pointer"
            >
              {loadingMore ? 'Loading...' : 'Load more'}
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {activeParticipationRows.map(({ item, vehicle, deal, status }) => {
            const title = vehicle
              ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`
              : item.vehicleTitle || `Vehicle ${item.vehicleId.slice(0, 8)}`;
            const image =
              vehicle?.images?.[vehicle.coverImageIndex || 0] ||
              item.vehicleImage ||
              `https://picsum.photos/seed/${item.vehicleId}/400/260`;
            const currentOrFinalBid = Number(
              vehicle?.finalSoldPrice || vehicle?.currentBid || item.highestBid || 0
            );

            return (
              <div
                key={item.vehicleId}
                className="bg-white border border-gray-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={image}
                    alt={title}
                    className="w-20 h-14 rounded-lg object-cover border border-gray-200 bg-gray-100 shrink-0"
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-gray-900 truncate">{title}</span>
                      <span
                        className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded border ${status.tone}`}
                      >
                        {status.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 tabular-nums">
                      <span>
                        Your Highest Bid:{' '}
                        <strong className="text-gray-900">
                          ₹{Number(item.highestBid || 0).toLocaleString('en-IN')}
                        </strong>
                      </span>
                      <span>
                        Current / Final:{' '}
                        <strong className="text-gray-900">
                          ₹{currentOrFinalBid.toLocaleString('en-IN')}
                        </strong>
                      </span>
                      <span className="text-gray-400">
                        {item.lastBidAt
                          ? new Date(item.lastBidAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {deal && (
                    <button
                      type="button"
                      onClick={() => onOpenDeal(deal)}
                      className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Open Deal</span>
                    </button>
                  )}
                  {vehicle && (
                    <button
                      type="button"
                      onClick={() => onSelectVehicle(vehicle)}
                      className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>View</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {hasMore && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadPage(false)}
                className="px-5 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Load more</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
