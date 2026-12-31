import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  Share2,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  ZoomIn,
  Play,
  Pause,
  Heart,
  Bookmark,
  Eye,
  MessageCircle,
  UserPlus,
  Check,
  ShieldCheck,
  Zap,
  AlertTriangle,
  Lock,
  Tag,
  Calendar,
  Flag,
  Radio,
  Package,
  FileText,
  Trophy,
  X,
  Copy,
  Sparkles,
  History,
  Gavel,
  ArrowUpDown,
  ChevronUp,
  ChevronDown,
  Users,
  Wallet,
  Loader2,
  TrendingUp
} from 'lucide-react';
import { Vehicle, User, Bid, Deal, LiveBidderEntry } from '../types';
import { generateVehicleAnalysis } from '../services/geminiService';
import { IdentityVerificationModal } from './IdentityVerificationModal';
import { playBidClickSound } from '../utils/soundEffects';
import { db, doc, collection, getDocs, setDoc, deleteDoc, query, where, limit } from '../firebase';
import { authFetch } from '../utils/apiClient';
import { getServerNow, syncServerClockFromTimestamp } from '../utils/serverClock';
import { fetchUserById, fetchUsersByIds, fetchUserByUsername } from '../utils/userCache';
import {
  formatDealFeePrompt,
  formatCountdown48h,
  getDealStatusLabel,
  isDealProtected,
  PROTECTED_MODE_BADGE_TEXT
} from './DealAssuranceModalBanner';

export interface PlaceBidResult {
  ok: boolean;
  error?: string;
  code?: string;
  currentBid?: number;
  endTime?: number;
  extensionCount?: number;
}

interface VehicleDetailProps {
  vehicle: Vehicle;
  onBack: () => void;
  onPlaceBid: (amount: number, requestId?: string) => Promise<PlaceBidResult | void> | void;
  onPlaceUpcomingBid?: () => void;
  onMarkSold?: () => void;
  onConvertToDirectSale?: (vehicleId: string, directPrice: number) => void;
  currentUser?: User;
  t: any;
  onViewProfile?: (user: User) => void;
  onFollowToggle?: (user: User) => void;
  allUsers?: User[];
  isFollowLoading?: boolean;
  onOpenChat?: (user: User) => void;
  onMessageSeller?: (sellerUsername: string) => void;
  onUpdateVehicle?: (patch: Partial<Vehicle>) => void;
  deal?: Deal | null;
  onOpenDeal?: (deal: Deal) => void;
  onDealUpdated?: (deal: Deal) => void;
  onPayDealFee?: (deal: Deal) => Promise<void>;
  onNavigateWallet?: () => void;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info' | 'warning', options?: { skipPersist?: boolean }) => void;
}

export const VehicleDetail: React.FC<VehicleDetailProps> = ({
  vehicle,
  onBack,
  onPlaceBid,
  onPlaceUpcomingBid,
  onMarkSold,
  onConvertToDirectSale,
  currentUser,
  t,
  onViewProfile,
  onFollowToggle,
  allUsers,
  isFollowLoading = false,
  onOpenChat,
  onMessageSeller,
  onUpdateVehicle,
  deal,
  onOpenDeal,
  onDealUpdated,
  onPayDealFee,
  onNavigateWallet,
  onShowToast
}) => {
  const formatPrice = (val: any): string => {
    const num = Number(val);
    return (isNaN(num) ? 0 : num).toLocaleString();
  };

  const [serverMinIncrement, setServerMinIncrement] = useState<number>(1);
  const [antiSnipingEnabled, setAntiSnipingEnabled] = useState<boolean>(false);

  const calculateMinBump = (currentBid: number = 0, pct = 0.001, floorBump = serverMinIncrement): number => {
    const base = Number(currentBid) || 0;
    const minStep = Math.max(1, Number(floorBump) || 1);
    return Math.max(minStep, Math.ceil(base * pct));
  };

  const calculateDefaultLeadingBid = (currentBid: number = 0, floorBump = serverMinIncrement): number => {
    const base = Number(currentBid) || 0;
    return base + calculateMinBump(base, 0.001, floorBump);
  };

  const [bidInput, setBidInput] = useState<string>(() =>
    String(calculateDefaultLeadingBid(vehicle.currentBid || vehicle.startingPrice || 0, 1))
  );
  const isInputFocusedRef = useRef<boolean>(false);

  const [oneClickBidEnabled, setOneClickBidEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('autobid_one_click_bid') !== 'false';
    } catch {
      return true;
    }
  });

  const [rememberOneClickInModal, setRememberOneClickInModal] = useState<boolean>(false);
  const prevBidRef = useRef<number>(vehicle.currentBid || vehicle.startingPrice || 0);

  const [analysis, setAnalysis] = useState<string | null>(null);
  const [isLoadingAnalysis, setIsLoadingAnalysis] = useState(false);
  const [showBidModal, setShowBidModal] = useState(false);
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  const [showDirectShiftModal, setShowDirectShiftModal] = useState(false);
  const [newDirectPrice, setNewDirectPrice] = useState<number>(
    vehicle.directPrice || vehicle.startingPrice || vehicle.currentBid || 100000
  );
  const [currentTimeLeft, setCurrentTimeLeft] = useState<string>('');
  const [nowTick, setNowTick] = useState<number>(() => getServerNow());
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [showRcModal, setShowRcModal] = useState(false);
  const [privateRcDetails, setPrivateRcDetails] = useState<{
    vehicleNumber?: string;
    rcCardNumber?: string;
    hasRcImage?: boolean;
  } | null>(null);
  const [rcObjectUrl, setRcObjectUrl] = useState<string | null>(null);
  const [isLoadingRcImage, setIsLoadingRcImage] = useState(false);
  const [isAutoScrollPaused, setIsAutoScrollPaused] = useState<boolean>(false);
  const [likesList, setLikesList] = useState<any[]>(vehicle.likesList || []);
  const [wishlistUsers, setWishlistUsers] = useState<any[]>(vehicle.wishlistUsers || []);
  const [viewersList, setViewersList] = useState<any[]>(vehicle.viewersList || []);
  const [viewsCount, setViewsCount] = useState<number>(() => Math.max(vehicle.views || 0, (vehicle.viewersList || []).length));
  const [engagementModal, setEngagementModal] = useState<{ type: 'likes' | 'wishlist' | 'views' } | null>(null);
  const [showBidHistoryModal, setShowBidHistoryModal] = useState(false);
  const [bidHistory, setBidHistory] = useState<Bid[]>([]);
  const [isLoadingBidHistory, setIsLoadingBidHistory] = useState<boolean>(false);
  const [bidHistoryError, setBidHistoryError] = useState<string | null>(null);
  const [bidHistorySort, setBidHistorySort] = useState<'chronological' | 'newest'>('chronological');
  const [inlineToast, setInlineToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedStock, setCopiedStock] = useState(false);

  // Live SSE auction state & optimistic bidding state
  const [liveBidders, setLiveBidders] = useState<LiveBidderEntry[]>([]);
  const [activeViewers, setActiveViewers] = useState<number>(1);
  const [participantCount, setParticipantCount] = useState<number>(() =>
    Array.isArray(vehicle.liveParticipants) ? vehicle.liveParticipants.length : 0
  );
  const [isBiddersCollapsed, setIsBiddersCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('autobid_live_bidders_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [showAllBidders, setShowAllBidders] = useState<boolean>(false);
  const [animatedBidderIds, setAnimatedBidderIds] = useState<Record<string, number>>({});
  const [pendingBidCount, setPendingBidCount] = useState<number>(0);
  const [optimisticBid, setOptimisticBid] = useState<{
    amount: number;
    requestId: string;
    timestamp: number;
  } | null>(null);
  const [bidFeedback, setBidFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    showWalletBtn?: boolean;
  } | null>(null);

  // Cancel this auction (Winner & Seller only)
  const [showCancelAuctionModal, setShowCancelAuctionModal] = useState(false);
  const [cancelActionLoading, setCancelActionLoading] = useState(false);
  const [cancelMode, setCancelMode] = useState<'mutual' | 'one_sided'>('mutual');
  const [cancelReason, setCancelReason] = useState('Vehicle condition mismatch');
  const [cancelExplanation, setCancelExplanation] = useState('');
  const [cancelVehicleCondition, setCancelVehicleCondition] = useState('');
  const [cancelFeedback, setCancelFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const onUpdateVehicleRef = useRef(onUpdateVehicle);
  onUpdateVehicleRef.current = onUpdateVehicle;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const confirmedStateRef = useRef<{
    currentBid: number;
    winningUserId?: string;
    winningUsername?: string;
    endTime: number;
    extensionCount: number;
  }>({
    currentBid: vehicle.currentBid || vehicle.startingPrice || 0,
    winningUserId: vehicle.winningUserId,
    winningUsername: vehicle.winningUsername,
    endTime: vehicle.endTime,
    extensionCount: vehicle.extensionCount || 0
  });
  const viewerIdRef = useRef<string>('');
  if (!viewerIdRef.current) {
    try {
      const existing = sessionStorage.getItem('autobid_sse_viewer_id');
      if (existing) {
        viewerIdRef.current = existing;
      } else {
        const created =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `vw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        sessionStorage.setItem('autobid_sse_viewer_id', created);
        viewerIdRef.current = created;
      }
    } catch {
      viewerIdRef.current = `vw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    }
  }

  const showToast = (type: 'success' | 'error' | 'info' | 'warning', text: string) => {
    if (onShowToast) {
      onShowToast(text, type, { skipPersist: true });
      return;
    }
    setInlineToast({ type: type === 'error' || type === 'warning' ? 'error' : 'success', text });
    const durationMs = type === 'error' || type === 'warning' ? 3000 : 500;
    setTimeout(() => setInlineToast(null), durationMs);
  };

  useEffect(() => {
    if (vehicle.likesList) setLikesList(vehicle.likesList);
    if (vehicle.wishlistUsers) setWishlistUsers(vehicle.wishlistUsers);
    if (vehicle.viewersList) setViewersList(vehicle.viewersList);
    if (typeof vehicle.views === 'number') {
      setViewsCount(prev => Math.max(prev, vehicle.views || 0));
    }
    const isCompromisedVehicle = Boolean(vehicle.isCompromised || vehicle.dealStatus === 'cancelled_mutual');
    confirmedStateRef.current = {
      currentBid: Math.max(confirmedStateRef.current.currentBid, vehicle.currentBid || vehicle.startingPrice || 0),
      winningUserId: isCompromisedVehicle ? undefined : (vehicle.winningUserId ?? confirmedStateRef.current.winningUserId),
      winningUsername: isCompromisedVehicle ? undefined : (vehicle.winningUsername ?? confirmedStateRef.current.winningUsername),
      endTime: vehicle.endTime || confirmedStateRef.current.endTime,
      extensionCount: Math.max(confirmedStateRef.current.extensionCount, vehicle.extensionCount || 0)
    };
  }, [vehicle.id, vehicle.views, vehicle.likesCount, vehicle.interestedCount, vehicle.watchCount, vehicle.currentBid, vehicle.endTime, vehicle.winningUserId, vehicle.winningUsername, vehicle.extensionCount, vehicle.isCompromised, vehicle.dealStatus]);

  // One-time limited fetch for engagement lists (zero Firestore listeners on detail page)
  useEffect(() => {
    if (!vehicle?.id) return;
    let cancelled = false;
    const loadEngagementOnce = async () => {
      try {
        const [viewsSnap, likesSnap, wishSnap] = await Promise.all([
          getDocs(query(collection(db, 'vehicles', vehicle.id, 'views'), limit(50))),
          getDocs(query(collection(db, 'vehicles', vehicle.id, 'likes'), limit(50))),
          getDocs(query(collection(db, 'vehicles', vehicle.id, 'wishlist'), limit(50)))
        ]);
        if (cancelled) return;
        const vList = viewsSnap.docs.map(d => d.data()).sort((a: any, b: any) => (b.timestamp || 0) - (a.timestamp || 0));
        const lList = likesSnap.docs.map(d => d.data()).sort((a: any, b: any) => (b.timestamp || 0) - (a.timestamp || 0));
        const wList = wishSnap.docs.map(d => d.data()).sort((a: any, b: any) => (b.timestamp || 0) - (a.timestamp || 0));
        setViewersList(vList);
        setViewsCount(prev => Math.max(prev, vList.length, vehicle.views || 0));
        setLikesList(lList);
        setWishlistUsers(wList);
      } catch {
        // Non-blocking
      }
    };
    void loadEngagementOnce();
    return () => {
      cancelled = true;
    };
  }, [vehicle.id]);

  // Lazily fetch and cache the seller profile if not already present in allUsers
  useEffect(() => {
    if (!vehicle?.ownerId && !vehicle?.ownerUsername) return;
    const alreadyCached = allUsers?.some(
      (u) =>
        (vehicle.ownerId && u.id === vehicle.ownerId) ||
        (vehicle.ownerUsername && (u.username || '').toLowerCase() === vehicle.ownerUsername.toLowerCase())
    );
    if (alreadyCached) return;

    if (vehicle.ownerId) {
      void fetchUserById(vehicle.ownerId);
    } else if (vehicle.ownerUsername) {
      void fetchUserByUsername(vehicle.ownerUsername);
    }
  }, [vehicle.ownerId, vehicle.ownerUsername, allUsers]);

  // Server-Sent Events (SSE) real-time live auction updates & viewer presence (auto-reconnects, zero Firestore listeners)
  useEffect(() => {
    const isDirect = vehicle?.listingType === 'direct' || vehicle?.status === 'Direct Sale';
    if (!vehicle?.id || isDirect) {
      setBidHistory([]);
      setLiveBidders([]);
      setIsLoadingBidHistory(false);
      return;
    }

    let closed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 1000;
    let animTimers: Array<ReturnType<typeof setTimeout>> = [];

    setIsLoadingBidHistory(true);
    setBidHistoryError(null);

    const triggerBidderHighlight = (uid: string) => {
      if (!uid) return;
      const token = Date.now();
      setAnimatedBidderIds(prev => ({ ...prev, [uid]: token }));
      const tId = setTimeout(() => {
        setAnimatedBidderIds(prev => {
          if (prev[uid] !== token) return prev;
          const next = { ...prev };
          delete next[uid];
          return next;
        });
      }, 1500);
      animTimers.push(tId);
    };

    const connect = () => {
      if (closed) return;
      const streamUrl = `/api/auctions/${encodeURIComponent(vehicle.id)}/stream?viewerId=${encodeURIComponent(viewerIdRef.current)}`;
      es = new EventSource(streamUrl);

      es.addEventListener('open', () => {
        backoffMs = 1000;
      });

      es.addEventListener('snapshot', (evt: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data || '{}');
          if (typeof data.serverNow === 'number') {
            syncServerClockFromTimestamp(data.serverNow);
          }
          if (typeof data.minBidIncrement === 'number') {
            setServerMinIncrement(Math.max(1, data.minBidIncrement));
          }
          if (typeof data.antiSnipingEnabled === 'boolean') {
            setAntiSnipingEnabled(data.antiSnipingEnabled);
          }
          if (typeof data.activeViewers === 'number') {
            setActiveViewers(Math.max(1, data.activeViewers));
          }
          if (Array.isArray(data.bidders)) {
            setLiveBidders(data.bidders);
            const uids = data.bidders.map((b: LiveBidderEntry) => b.userId).filter(Boolean);
            if (uids.length > 0) void fetchUsersByIds(uids);
          }
          if (typeof data.participantCount === 'number') {
            setParticipantCount(data.participantCount);
          }
          if (Array.isArray(data.recentBids)) {
            setBidHistory(data.recentBids);
          }
          setIsLoadingBidHistory(false);
          setBidHistoryError(null);

          const serverBid = Number(data.currentBid || 0);
          const serverEnd = Number(data.endTime || 0);
          const serverExt = Number(data.extensionCount || 0);
          confirmedStateRef.current = {
            currentBid: serverBid,
            winningUserId: data.winningUserId ?? confirmedStateRef.current.winningUserId,
            winningUsername: data.winningUsername ?? confirmedStateRef.current.winningUsername,
            endTime: serverEnd || confirmedStateRef.current.endTime,
            extensionCount: serverExt
          };

          const patch: Partial<Vehicle> = {};
          if (serverBid > 0) patch.currentBid = serverBid;
          if (data.winningUserId !== undefined) patch.winningUserId = data.winningUserId || undefined;
          if (data.winningUsername !== undefined) patch.winningUsername = data.winningUsername || undefined;
          if (serverEnd > 0) patch.endTime = serverEnd;
          if (data.status) patch.status = data.status;
          if (typeof data.isConcluded === 'boolean') patch.isConcluded = data.isConcluded;
          if (typeof data.extensionCount === 'number') patch.extensionCount = data.extensionCount;
          if (Object.keys(patch).length > 0) {
            onUpdateVehicleRef.current?.(patch);
          }
        } catch {
          // Ignore malformed frame
        }
      });

      es.addEventListener('bid_update', (evt: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data || '{}');
          if (typeof data.serverNow === 'number') {
            syncServerClockFromTimestamp(data.serverNow);
          }
          if (typeof data.minBidIncrement === 'number') {
            setServerMinIncrement(Math.max(1, data.minBidIncrement));
          }
          if (typeof data.antiSnipingEnabled === 'boolean') {
            setAntiSnipingEnabled(data.antiSnipingEnabled);
          }
          if (typeof data.activeViewers === 'number') {
            setActiveViewers(Math.max(1, data.activeViewers));
          }
          if (typeof data.participantCount === 'number') {
            setParticipantCount(data.participantCount);
          }
          if (Array.isArray(data.bidders)) {
            setLiveBidders(data.bidders);
            const uids = data.bidders.map((b: LiveBidderEntry) => b.userId).filter(Boolean);
            if (uids.length > 0) void fetchUsersByIds(uids);
          }
          if (data.newBid) {
            setBidHistory((prev) => {
              if (prev.some((b) => b.id && b.id === data.newBid.id)) return prev;
              return [...prev, data.newBid].sort(
                (a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0) || (Number(a.amount) || 0) - (Number(b.amount) || 0)
              );
            });
          }

          const newBidAmount = Number(data.currentBid || 0);
          const newEndTime = Number(data.endTime || 0);
          const newExtCount = Number(data.extensionCount || 0);
          const prevConfirmedBid = confirmedStateRef.current.currentBid;

          confirmedStateRef.current = {
            currentBid: Math.max(prevConfirmedBid, newBidAmount),
            winningUserId: data.winningUserId ?? confirmedStateRef.current.winningUserId,
            winningUsername: data.winningUsername ?? confirmedStateRef.current.winningUsername,
            endTime: newEndTime || confirmedStateRef.current.endTime,
            extensionCount: Math.max(confirmedStateRef.current.extensionCount, newExtCount)
          };

          if (data.winningUserId) {
            triggerBidderHighlight(String(data.winningUserId));
            if (data.winningUserId !== currentUserRef.current?.id && newBidAmount > prevConfirmedBid) {
              playBidClickSound();
            }
          }

          setOptimisticBid((prev) => (prev && newBidAmount >= prev.amount ? null : prev));

          const patch: Partial<Vehicle> = {
            currentBid: newBidAmount,
            winningUserId: data.winningUserId || undefined,
            winningUsername: data.winningUsername || undefined,
            lastBidAt: Number(data.lastBidAt || Date.now()),
            ...(newEndTime > 0 ? { endTime: newEndTime } : {}),
            ...(typeof data.extensionCount === 'number' ? { extensionCount: data.extensionCount } : {})
          };
          onUpdateVehicleRef.current?.(patch);

          if (data.extended) {
            showToast('success', `Last-30s bid extended auction end time by +30s (${newExtCount}/10).`);
          }
        } catch {
          // Ignore malformed frame
        }
      });

      es.addEventListener('presence', (evt: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data || '{}');
          if (typeof data.serverNow === 'number') {
            syncServerClockFromTimestamp(data.serverNow);
          }
          if (typeof data.activeViewers === 'number') {
            setActiveViewers(Math.max(1, data.activeViewers));
          }
        } catch {}
      });

      es.addEventListener('auction_ended', (evt: MessageEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data || '{}');
          if (typeof data.serverNow === 'number') {
            syncServerClockFromTimestamp(data.serverNow);
          }
          setOptimisticBid(null);
          const isCompromisedEvt = Boolean(data.isCompromised || data.dealStatus === 'cancelled_mutual');
          if (isCompromisedEvt) {
            confirmedStateRef.current.winningUserId = undefined;
            confirmedStateRef.current.winningUsername = undefined;
          }
          onUpdateVehicleRef.current?.({
            status: data.status || 'Ended',
            isConcluded: true,
            ...(isCompromisedEvt
              ? ({
                  isCompromised: true,
                  dealStatus: 'cancelled_mutual',
                  compromisedAt: data.compromisedAt || Date.now(),
                  winningUserId: undefined,
                  winningUsername: undefined,
                  winningBidderId: undefined,
                  userBidStatus: undefined,
                  finalSoldPrice: undefined,
                } as Partial<Vehicle>)
              : {
                  finalSoldPrice: data.finalSoldPrice ?? data.currentBid,
                  ...(data.winningUserId !== undefined ? { winningUserId: data.winningUserId || undefined } : {}),
                  ...(data.winningUsername !== undefined ? { winningUsername: data.winningUsername || undefined } : {}),
                }),
            ...(typeof data.currentBid === 'number' && data.currentBid > 0 ? { currentBid: data.currentBid } : {}),
          });
        } catch {}
      });

      es.addEventListener('vehicle_deleted', () => {
        closed = true;
        if (es) {
          es.close();
          es = null;
        }
        onUpdateVehicleRef.current?.({ isDeleted: true });
      });

      es.onerror = () => {
        if (closed) return;
        if (es && es.readyState === EventSource.CLOSED) {
          es.close();
          es = null;
          const delay = backoffMs;
          backoffMs = Math.min(15000, backoffMs * 2);
          reconnectTimer = setTimeout(connect, delay);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      animTimers.forEach((tId) => clearTimeout(tId));
      if (es) es.close();
    };
  }, [vehicle.id, vehicle.listingType]);

  // On-demand full bid history fetch when opening Bid History modal (for admins/owners/viewers)
  useEffect(() => {
    if (!showBidHistoryModal || !vehicle?.id) return;
    let cancelled = false;
    const loadFullHistory = async () => {
      setIsLoadingBidHistory(true);
      try {
        const snap = await getDocs(
          query(collection(db, 'bids'), where('vehicleId', '==', vehicle.id), limit(150))
        );
        if (cancelled) return;
        const events: Bid[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Bid, 'id'>)
        }));
        events.sort(
          (a, b) =>
            (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0) ||
            (Number(a.amount) || 0) - (Number(b.amount) || 0)
        );
        if (events.length > 0) {
          setBidHistory((prev) => {
            const byId = new Map<string, Bid>();
            events.forEach((b) => byId.set(b.id || `${b.userId}_${b.timestamp}_${b.amount}`, b));
            prev.forEach((b) => byId.set(b.id || `${b.userId}_${b.timestamp}_${b.amount}`, b));
            return Array.from(byId.values()).sort(
              (a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0) || (Number(a.amount) || 0) - (Number(b.amount) || 0)
            );
          });
          const bidderUids = events
            .map((b) => b.userId || b.bidderId)
            .filter((uid): uid is string => Boolean(uid));
          if (bidderUids.length > 0) {
            void fetchUsersByIds(bidderUids);
          }
        }
        setBidHistoryError(null);
      } catch {
        // Retain SSE recentBids if Firestore read fails
      } finally {
        if (!cancelled) setIsLoadingBidHistory(false);
      }
    };
    void loadFullHistory();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowBidHistoryModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showBidHistoryModal, vehicle.id]);

  const isLiked = Boolean(currentUser?.id && likesList.some(u => u.userId === currentUser.id));
  const isWishlisted = Boolean(currentUser?.id && wishlistUsers.some(u => u.userId === currentUser.id));
  const likesCount = Math.max(likesList.length, vehicle.likesCount || 0);
  const wishlistCount = Math.max(wishlistUsers.length, vehicle.interestedCount || vehicle.watchCount || 0);

  useEffect(() => {
    if (!vehicle?.id) return;
    setViewsCount(prev => Math.max(prev, (vehicle.views || 0) + 1));

    if (!currentUser?.id) return;
    const viewerObj = {
      userId: currentUser.id,
      username: currentUser.username || 'Verified Member',
      fullName: currentUser.fullName || currentUser.username || 'Auksion Member',
      avatarUrl: currentUser.avatarUrl || '',
      timestamp: Date.now()
    };

    const persistRealView = async () => {
      try {
        await setDoc(doc(db, 'vehicles', vehicle.id, 'views', currentUser.id), viewerObj, { merge: true });
        await authFetch(`/api/vehicles/${vehicle.id}/engage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        }).catch(() => {});
      } catch (err) {
        console.warn("View record warn:", err);
      }
    };

    persistRealView();
  }, [vehicle.id, currentUser?.id]);

  const handleToggleLike = async () => {
    if (!currentUser?.id) {
      showToast('error', 'Please sign in to like this vehicle.');
      return;
    }
    const alreadyLiked = likesList.some(u => u.userId === currentUser.id);
    const likeEntry = {
      userId: currentUser.id,
      username: currentUser.username,
      fullName: currentUser.fullName || currentUser.username,
      avatarUrl: currentUser.avatarUrl || '',
      timestamp: Date.now()
    };

    setLikesList((prev) =>
      alreadyLiked
        ? prev.filter((u) => u.userId !== currentUser.id)
        : [likeEntry, ...prev.filter((u) => u.userId !== currentUser.id)]
    );

    try {
      const likeRef = doc(db, 'vehicles', vehicle.id, 'likes', currentUser.id);
      if (alreadyLiked) {
        await deleteDoc(likeRef);
      } else {
        await setDoc(likeRef, likeEntry);
      }
      const res = await authFetch(`/api/vehicles/${vehicle.id}/engage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'like', active: !alreadyLiked })
      });
      if (res.ok && onUpdateVehicle) {
        const data = await res.json();
        if (data.success) {
          onUpdateVehicle({ likesCount: data.likesCount });
        }
      }
    } catch (err) {
      console.warn("Error updating likes:", err);
    }
  };

  const handleToggleWishlist = async () => {
    if (!currentUser?.id) {
      showToast('error', 'Please sign in to save this vehicle to your wishlist.');
      return;
    }
    const alreadySaved = wishlistUsers.some(u => u.userId === currentUser.id);
    const wishEntry = {
      userId: currentUser.id,
      username: currentUser.username,
      fullName: currentUser.fullName || currentUser.username,
      avatarUrl: currentUser.avatarUrl || '',
      timestamp: Date.now()
    };

    setWishlistUsers((prev) =>
      alreadySaved
        ? prev.filter((u) => u.userId !== currentUser.id)
        : [wishEntry, ...prev.filter((u) => u.userId !== currentUser.id)]
    );

    try {
      const wishRef = doc(db, 'vehicles', vehicle.id, 'wishlist', currentUser.id);
      if (alreadySaved) {
        await deleteDoc(wishRef);
      } else {
        await setDoc(wishRef, wishEntry);
      }
      const res = await authFetch(`/api/vehicles/${vehicle.id}/engage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'wishlist', active: !alreadySaved })
      });
      if (res.ok && onUpdateVehicle) {
        const data = await res.json();
        if (data.success) {
          onUpdateVehicle({ watchCount: data.watchCount, interestedCount: data.interestedCount });
        }
      }
    } catch (err) {
      console.warn("Error updating wishlist:", err);
    }
  };

  const handleSharePost = async () => {
    const shareTitle = `${vehicle.year} ${vehicle.make} ${vehicle.model} on Auksion`;
    const shareText = `Check out this ${vehicle.year} ${vehicle.make} ${vehicle.model} on Auksion! Current Bid: ₹${(vehicle.currentBid || vehicle.startingPrice || 0).toLocaleString()}`;
    const shareUrl = window.location.href;

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: shareUrl
        });
        return;
      } catch (err: any) {
        if (err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('success', 'Vehicle link copied to clipboard.');
    } catch {
      showToast('success', `Link ready: ${shareUrl}`);
    }
  };

  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const thumbnailContainerRef = useRef<HTMLDivElement | null>(null);
  const thumbnailRefs = useRef<(HTMLDivElement | null)[]>([]);

  const now = getServerNow();
  const isDirectSale = vehicle.listingType === 'direct' || vehicle.status === 'Direct Sale' || (vehicle.status as any) === 'Direct Sale';
  const isUpcoming = !isDirectSale && ((vehicle.startTime && vehicle.startTime > now) || vehicle.status === 'Upcoming');
  const isEnded = !isDirectSale && (vehicle.status === 'Sold' || (!isUpcoming && vehicle.endTime <= now));
  const isLive = !isDirectSale && !isUpcoming && !isEnded;
  const isOwner = Boolean(currentUser && currentUser.id && vehicle.ownerId === currentUser.id);
  const isStaffViewer = Boolean(
    currentUser?.role && ['admin', 'finance', 'accountant', 'support', 'employee'].includes(currentUser.role)
  );
  const isWinnerViewer = Boolean(
    currentUser?.id &&
      !vehicle.isCompromised &&
      vehicle.dealStatus !== 'cancelled_mutual' &&
      ((vehicle.winningUserId && vehicle.winningUserId === currentUser.id) ||
        (deal &&
          deal.buyerId === currentUser.id &&
          !['cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status)))
  );
  const canViewPrivateRc = Boolean(currentUser?.id && (isOwner || isWinnerViewer || isStaffViewer));
  const isUnsoldAuction = !isDirectSale && isEnded && vehicle.status !== 'Sold' && !vehicle.isCompromised && vehicle.dealStatus !== 'cancelled_mutual' && (!vehicle.winningUserId || vehicle.currentBid === vehicle.startingPrice);

  useEffect(() => {
    if (!canViewPrivateRc || !vehicle?.id) {
      setPrivateRcDetails(null);
      setRcObjectUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    let cancelled = false;
    void authFetch(`/api/vehicles/${encodeURIComponent(vehicle.id)}/private-details`)
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json().catch(() => null);
      })
      .then((data) => {
        if (cancelled || !data?.success) return;
        const details = data.details || data;
        setPrivateRcDetails({
          vehicleNumber: details.vehicleNumber,
          rcCardNumber: details.rcCardNumber,
          hasRcImage: Boolean(data.hasRcCardImage ?? data.hasRcImage),
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [canViewPrivateRc, vehicle?.id]);

  useEffect(() => {
    if (!canViewPrivateRc || !vehicle?.id) return;
    if (!privateRcDetails?.hasRcImage && !showRcModal) return;

    let cancelled = false;
    setIsLoadingRcImage(true);
    void authFetch(`/api/vehicles/${encodeURIComponent(vehicle.id)}/rc-card`)
      .then(async (res) => {
        if (!res.ok) return null;
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        if (!blob || blob.size === 0) {
          setIsLoadingRcImage(false);
          return;
        }
        const nextUrl = URL.createObjectURL(blob);
        setRcObjectUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return nextUrl;
        });
        setIsLoadingRcImage(false);
      })
      .catch(() => {
        if (!cancelled) setIsLoadingRcImage(false);
      });

    return () => {
      cancelled = true;
    };
  }, [canViewPrivateRc, vehicle?.id, privateRcDetails?.hasRcImage, showRcModal]);

  useEffect(() => {
    return () => {
      setRcObjectUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  const authorizedRcImageSrc = canViewPrivateRc ? rcObjectUrl || vehicle.rcCardUrl || null : null;
  const authorizedRcNumber = canViewPrivateRc ? privateRcDetails?.rcCardNumber || vehicle.rcCardNumber : undefined;
  const authorizedVehicleNumber = canViewPrivateRc ? privateRcDetails?.vehicleNumber || vehicle.vehicleNumber : undefined;

  const sellerUser: User | undefined = allUsers?.find(u =>
    (vehicle.ownerId && u.id === vehicle.ownerId) ||
    (vehicle.ownerUsername && (u.username || '').toLowerCase() === vehicle.ownerUsername.toLowerCase())
  );

  const isFollowingSeller = Boolean(
    currentUser?.followingIds && (
      (vehicle.ownerId && currentUser.followingIds.includes(vehicle.ownerId)) ||
      (sellerUser?.id && currentUser.followingIds.includes(sellerUser.id))
    )
  );

  const sellerFollowsMe = Boolean(
    (sellerUser?.followingIds && currentUser?.id && sellerUser.followingIds.includes(currentUser.id)) ||
    (currentUser?.followersIds && (
      (vehicle.ownerId && currentUser.followersIds.includes(vehicle.ownerId)) ||
      (sellerUser?.id && currentUser.followersIds.includes(sellerUser.id))
    ))
  );

  const resolvedSeller: User = sellerUser || {
    id: vehicle.ownerId || 'seller_' + (vehicle.ownerUsername || 'user'),
    username: vehicle.ownerUsername || 'seller',
    fullName: vehicle.ownerUsername ? `@${vehicle.ownerUsername}` : 'Vehicle Seller',
    avatarUrl: `https://i.pravatar.cc/150?u=${vehicle.ownerUsername || vehicle.ownerId || 'seller'}`,
    followers: 0,
    following: 0,
    bio: 'Vehicle Seller on Auksion'
  };

  const askingPrice = vehicle.startingPrice || vehicle.currentBid || 0;
  const upcomingBids = vehicle.upcomingBids || [];
  const lastPreBidder = upcomingBids.length > 0 ? upcomingBids[upcomingBids.length - 1] : null;
  const hasUserPreBid = currentUser ? upcomingBids.some(b => b.userId === currentUser.id) : false;
  const isUserLeadingPreBid = lastPreBidder && currentUser && lastPreBidder.userId === currentUser.id;

  const galleryImages = (vehicle.images && vehicle.images.length > 0)
    ? vehicle.images
    : [0, 1, 2, 3].map((i) => `https://picsum.photos/id/${vehicle.imageSeed + i}/1200/800`);

  const initialCover = (vehicle.images && vehicle.images.length > 0)
    ? (vehicle.coverImageIndex !== undefined && vehicle.images[vehicle.coverImageIndex] ? vehicle.images[vehicle.coverImageIndex] : vehicle.images[0])
    : galleryImages[0];

  const [mainImage, setMainImage] = useState<string>(initialCover);

  useEffect(() => {
    const cover = (vehicle.images && vehicle.images.length > 0)
      ? (vehicle.coverImageIndex !== undefined && vehicle.images[vehicle.coverImageIndex] ? vehicle.images[vehicle.coverImageIndex] : vehicle.images[0])
      : `https://picsum.photos/id/${vehicle.imageSeed}/1200/800`;
    setMainImage(cover);
    setBidInput(String(calculateDefaultLeadingBid(vehicle.currentBid || vehicle.startingPrice || 0)));
    setOptimisticBid(null);
    setBidFeedback(null);
    setPendingBidCount(0);
    setShowAllBidders(false);
  }, [vehicle.id]);

  const currentImageIndex = Math.max(0, galleryImages.indexOf(mainImage));

  const handlePrevImage = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextIdx = (currentImageIndex - 1 + galleryImages.length) % galleryImages.length;
    setMainImage(galleryImages[nextIdx]);
  };

  const handleNextImage = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextIdx = (currentImageIndex + 1) % galleryImages.length;
    setMainImage(galleryImages[nextIdx]);
  };

  useEffect(() => {
    if (galleryImages.length <= 1 || isAutoScrollPaused || isLightboxOpen) return;
    const interval = setInterval(() => {
      setMainImage((prev) => {
        const idx = galleryImages.indexOf(prev);
        const nextIdx = (idx + 1) % galleryImages.length;
        return galleryImages[nextIdx];
      });
    }, 3800);
    return () => clearInterval(interval);
  }, [galleryImages, isAutoScrollPaused, isLightboxOpen]);

  useEffect(() => {
    const activeThumb = thumbnailRefs.current[currentImageIndex];
    const container = thumbnailContainerRef.current;
    if (activeThumb && container) {
      const targetLeft = activeThumb.offsetLeft - (container.clientWidth / 2) + (activeThumb.clientWidth / 2);
      container.scrollTo({
        left: targetLeft,
        behavior: 'smooth'
      });
    }
  }, [currentImageIndex]);

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartXRef.current = e.touches[0].clientX;
    touchStartYRef.current = e.touches[0].clientY;
    setIsAutoScrollPaused(true);
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartXRef.current !== null && touchStartYRef.current !== null) {
      const touchEndX = e.changedTouches[0].clientX;
      const touchEndY = e.changedTouches[0].clientY;
      const diffX = touchStartXRef.current - touchEndX;
      const diffY = touchStartYRef.current - touchEndY;

      if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 35) {
        if (diffX > 0) {
          const nextIdx = (currentImageIndex + 1) % galleryImages.length;
          setMainImage(galleryImages[nextIdx]);
        } else {
          const prevIdx = (currentImageIndex - 1 + galleryImages.length) % galleryImages.length;
          setMainImage(galleryImages[prevIdx]);
        }
      }
    }
    touchStartXRef.current = null;
    touchStartYRef.current = null;
    const resumeTimer = setTimeout(() => {
      setIsAutoScrollPaused(false);
    }, 4500);
    return () => clearTimeout(resumeTimer);
  };

  useEffect(() => {
    const formatDiff = (diffMs: number) => {
      if (diffMs <= 0) return '0m 0s';
      const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diffMs % (1000 * 60)) / 1000);
      const pad = (n: number) => n.toString().padStart(2, '0');

      if (days > 0) return `${days}d ${hours}h ${pad(minutes)}m`;
      if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
      return `${pad(minutes)}m ${pad(seconds)}s`;
    };

    const updateTimer = () => {
      const currentNow = getServerNow();
      setNowTick(currentNow);
      if (isEnded) {
        setCurrentTimeLeft('Auction Ended');
      } else if (isUpcoming) {
        const diff = (vehicle.startTime || currentNow) - currentNow;
        setCurrentTimeLeft(diff > 0 ? `Starts in ${formatDiff(diff)}` : 'Starting now...');
      } else {
        const diff = vehicle.endTime - currentNow;
        setCurrentTimeLeft(diff > 0 ? formatDiff(diff) : 'Ended');
      }
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [vehicle.endTime, vehicle.startTime, vehicle.status, isUpcoming, isEnded]);

  const confirmedBidBase = vehicle.currentBid || vehicle.startingPrice || 0;
  const effectiveCurrentBid = Math.max(confirmedBidBase, optimisticBid?.amount || 0);
  const effectiveWinningUsername =
    optimisticBid && optimisticBid.amount >= confirmedBidBase && currentUser
      ? currentUser.username
      : vehicle.winningUsername;
  const parsedBidAmount = bidInput.trim() === '' ? 0 : parseInt(bidInput, 10) || 0;
  const availableWalletBalance = currentUser
    ? Math.max(0, Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0))
    : 0;
  const needsMinWalletDeposit = Boolean(currentUser && availableWalletBalance < 30);
  const isFinal90Seconds = isLive && vehicle.endTime - nowTick > 0 && vehicle.endTime - nowTick <= 90_000;

  useEffect(() => {
    const cur = vehicle.currentBid || vehicle.startingPrice || 0;
    if (prevBidRef.current !== undefined && cur > prevBidRef.current) {
      playBidClickSound();
      if (!isInputFocusedRef.current) {
        setBidInput((prevStr) => {
          const prevVal = parseInt(prevStr, 10) || 0;
          if (prevVal <= cur) {
            return String(calculateDefaultLeadingBid(cur));
          }
          return prevStr;
        });
      }
    }
    prevBidRef.current = cur;
  }, [vehicle.currentBid, vehicle.startingPrice, serverMinIncrement]);

  const computeQuickBidAmount = (pct: number): number => {
    const base = effectiveCurrentBid;
    const step = calculateMinBump(base, pct);
    return base + step;
  };

  const quickPct01Amount = computeQuickBidAmount(0.001);
  const quickPct05Amount = computeQuickBidAmount(0.005);
  const quickPct10Amount = computeQuickBidAmount(0.01);
  const quickBoostAmount = computeQuickBidAmount(0.02);

  const handleQuickBidSelect = (targetAmount: number) => {
    isInputFocusedRef.current = false;
    setBidInput(String(targetAmount));
    setBidFeedback(null);
  };

  const toggleOneClickBid = (enabled: boolean) => {
    setOneClickBidEnabled(enabled);
    try {
      localStorage.setItem('autobid_one_click_bid', enabled ? 'true' : 'false');
    } catch {}
  };

  const toggleBiddersCollapsed = () => {
    setIsBiddersCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('autobid_live_bidders_collapsed', next ? 'true' : 'false');
      } catch {}
      return next;
    });
  };

  const formatRelativeAgo = (ts: number): string => {
    if (!ts) return 'just now';
    const diffSec = Math.max(0, Math.floor((nowTick - ts) / 1000));
    if (diffSec < 5) return 'just now';
    if (diffSec < 60) return `${diffSec} ${diffSec === 1 ? 'second' : 'seconds'} ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} ${diffMin === 1 ? 'minute' : 'minutes'} ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} ${diffHr === 1 ? 'hour' : 'hours'} ago`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay} ${diffDay === 1 ? 'day' : 'days'} ago`;
  };

  // Merge SSE liveBidders with optimistic bid so the current user's rapid click appears at the top immediately
  const displayedLiveBidders: LiveBidderEntry[] = React.useMemo(() => {
    const map = new Map<string, LiveBidderEntry>();
    for (const b of liveBidders) {
      map.set(b.userId, b);
    }
    if (optimisticBid && currentUser?.id) {
      const existingSelf = map.get(currentUser.id);
      if (!existingSelf || optimisticBid.amount > existingSelf.amount) {
        map.set(currentUser.id, {
          userId: currentUser.id,
          username: currentUser.username || existingSelf?.username || 'you',
          fullName: currentUser.fullName || existingSelf?.fullName,
          avatarUrl: currentUser.avatarUrl || existingSelf?.avatarUrl,
          amount: optimisticBid.amount,
          timestamp: optimisticBid.timestamp,
          bidCount: (existingSelf?.bidCount || 0) + 1
        });
      }
    }
    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.timestamp - b.timestamp;
    });
    return list;
  }, [liveBidders, optimisticBid, currentUser?.id, currentUser?.username, currentUser?.fullName, currentUser?.avatarUrl]);

  const totalParticipantsCount = Math.max(
    participantCount,
    displayedLiveBidders.length,
    Array.isArray(vehicle.liveParticipants) ? vehicle.liveParticipants.length : 0
  );

  const handleGenerateAnalysis = async () => {
    setIsLoadingAnalysis(true);
    const result = await generateVehicleAnalysis(vehicle);
    setAnalysis(result);
    setIsLoadingAnalysis(false);
  };

  const executeBid = async (targetAmount: number) => {
    if (!currentUser) {
      showToast('error', 'Please sign in to place a bid.');
      return;
    }
    if (currentUser && vehicle.ownerId && vehicle.ownerId === currentUser.id) {
      const msg = 'You cannot place bids on your own vehicle listing.';
      setBidFeedback({ type: 'error', text: msg });
      showToast('error', msg);
      return;
    }
    if (needsMinWalletDeposit) {
      const msg = 'Add at least ₹30 to your wallet to start bidding';
      setBidFeedback({ type: 'error', text: msg, showWalletBtn: true });
      showToast('error', msg);
      return;
    }
    if (currentUser && !currentUser.isVerified && currentUser.role !== 'admin') {
      setShowVerificationModal(true);
      return;
    }

    const baseNow = Math.max(
      confirmedStateRef.current.currentBid,
      vehicle.currentBid || vehicle.startingPrice || 0,
      optimisticBid?.amount || 0
    );
    const minRequired = baseNow + Math.max(1, serverMinIncrement);
    if (!Number.isInteger(targetAmount) || targetAmount < minRequired) {
      const msg = `Your bid must be at least ₹${formatPrice(minRequired)}.`;
      setBidFeedback({ type: 'error', text: msg });
      showToast('error', msg);
      return;
    }

    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `bid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const clickTs = getServerNow();
    setBidFeedback(null);
    setPendingBidCount((c) => c + 1);
    setOptimisticBid({ amount: targetAmount, requestId, timestamp: clickTs });
    setAnimatedBidderIds((prev) => ({ ...prev, [currentUser.id]: clickTs }));

    // Immediately step the suggested bid input upward so rapid repeated clicks are never dropped or duplicated
    const nextStep = calculateMinBump(targetAmount, 0.001);
    isInputFocusedRef.current = false;
    setBidInput(String(targetAmount + nextStep));

    try {
      const result = await onPlaceBid(targetAmount, requestId);
      if (result && result.ok === false) {
        setOptimisticBid((prev) => {
          if (!prev) return null;
          if (prev.requestId === requestId) return null;
          return prev;
        });
        const confirmedBase = Math.max(
          confirmedStateRef.current.currentBid,
          vehicle.currentBid || vehicle.startingPrice || 0
        );
        if (!isInputFocusedRef.current) {
          setBidInput(String(calculateDefaultLeadingBid(confirmedBase)));
        }
        const errMsg = result.error || 'Bid could not be placed.';
        setBidFeedback({
          type: 'error',
          text: errMsg,
          showWalletBtn: result.code === 'INSUFFICIENT_WALLET_MIN_30'
        });
      } else {
        const confirmedAmount = Number(result?.currentBid || targetAmount);
        confirmedStateRef.current.currentBid = Math.max(confirmedStateRef.current.currentBid, confirmedAmount);
        setOptimisticBid((prev) => (prev && prev.requestId === requestId ? null : prev));
        setBidFeedback({
          type: 'success',
          text: `Bid confirmed at ₹${formatPrice(confirmedAmount)}`
        });
        setTimeout(() => {
          setBidFeedback((prev) => (prev?.type === 'success' ? null : prev));
        }, 2500);
      }
    } catch (err: any) {
      setOptimisticBid((prev) => (prev && prev.requestId === requestId ? null : prev));
      setBidFeedback({
        type: 'error',
        text: err?.message || 'Unable to place bid right now. Rolled back to confirmed bid.'
      });
    } finally {
      setPendingBidCount((c) => Math.max(0, c - 1));
    }
  };

  const handleBidSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const targetAmount = parsedBidAmount;
    const minRequired = effectiveCurrentBid + Math.max(1, serverMinIncrement);
    if (!targetAmount || targetAmount < minRequired) {
      const msg = `Your bid must be at least ₹${formatPrice(minRequired)}.`;
      setBidFeedback({ type: 'error', text: msg });
      showToast('error', msg);
      return;
    }
    if (currentUser && vehicle.ownerId && vehicle.ownerId === currentUser.id) {
      showToast('error', 'You cannot place bids on your own vehicle listing.');
      return;
    }
    if (needsMinWalletDeposit) {
      const msg = 'Add at least ₹30 to your wallet to start bidding';
      setBidFeedback({ type: 'error', text: msg, showWalletBtn: true });
      showToast('error', msg);
      return;
    }
    if (currentUser && !currentUser.isVerified && currentUser.role !== 'admin') {
      setShowVerificationModal(true);
      return;
    }

    if (oneClickBidEnabled) {
      void executeBid(targetAmount);
    } else {
      setShowBidModal(true);
    }
  };

  const handleConfirmBid = () => {
    if (rememberOneClickInModal) {
      toggleOneClickBid(true);
    }
    setShowBidModal(false);
    void executeBid(parsedBidAmount);
  };

  const handleUpcomingBidClick = () => {
    if (currentUser && vehicle.ownerId && vehicle.ownerId === currentUser.id) {
      showToast('error', 'You cannot place bids on your own vehicle listing.');
      return;
    }
    if (needsMinWalletDeposit) {
      const msg = 'Add at least ₹30 to your wallet to start bidding';
      setBidFeedback({ type: 'error', text: msg, showWalletBtn: true });
      showToast('error', msg);
      return;
    }
    if (currentUser && !currentUser.isVerified && currentUser.role !== 'admin') {
      setShowVerificationModal(true);
      return;
    }
    if (onPlaceUpcomingBid) {
      onPlaceUpcomingBid();
    }
  };

  const renderBiddingCard = () => (
    <div className="bg-white p-5 rounded-lg border border-gray-200 shadow-xs lg:sticky lg:top-20 space-y-4">
      <div>
        <h1 className="text-lg sm:text-xl font-bold text-gray-900 leading-snug">
          {vehicle.year} {vehicle.make} {vehicle.model}
        </h1>

        <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500 mt-2">
          <span
            className={`font-semibold px-2 py-0.5 rounded-lg text-[11px] border inline-flex items-center gap-1 ${
              isLive
                ? 'bg-red-50 text-red-700 border-red-200'
                : isEnded && vehicle.status === 'Sold'
                ? 'bg-green-50 text-green-700 border-green-200'
                : 'bg-gray-100 text-gray-700 border-gray-200'
            }`}
          >
            {isDirectSale ? (
              <>
                <Tag className="w-3 h-3" />
                <span>Direct Sale</span>
              </>
            ) : isUpcoming ? (
              <>
                <Calendar className="w-3 h-3" />
                <span>Upcoming</span>
              </>
            ) : isEnded ? (
              <>
                <Flag className="w-3 h-3" />
                <span>Concluded</span>
              </>
            ) : (
              <>
                <Radio className="w-3 h-3" />
                <span>Live Auction</span>
              </>
            )}
          </span>
          <span className="px-2 py-0.5 bg-gray-100 text-gray-800 border border-gray-200 font-mono font-semibold rounded-lg text-[11px] inline-flex items-center gap-1">
            <Package className="w-3 h-3 text-gray-500" />
            <span>#{vehicle.stockNumber || (vehicle.id ? vehicle.id.slice(-8) : 'N/A')}</span>
          </span>
          <span className={`font-mono text-xs ml-auto tabular-nums flex items-center gap-1.5 ${isFinal90Seconds ? 'text-red-600 font-bold' : 'text-gray-500'}`}>
            {isFinal90Seconds && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 animate-ping" />
            )}
            <span>{isDirectSale ? '90 Days Valid' : currentTimeLeft}</span>
            {antiSnipingEnabled && (vehicle.extensionCount || 0) > 0 && !isDirectSale && (
              <span className="text-[10px] bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded font-semibold">
                +{vehicle.extensionCount}×30s
              </span>
            )}
          </span>
        </div>
      </div>

      {/* Price Display */}
      <div className="bg-gray-50 p-4 rounded-lg border border-gray-200">
        <div className="flex justify-between items-baseline">
          <span className="text-xs font-medium text-gray-500">
            {isDirectSale ? 'Fixed Price' : isUpcoming ? 'Asking Price' : t.currentBid}
          </span>
          <span className="text-2xl font-bold text-gray-900 tabular-nums tracking-tight">
            ₹{formatPrice(isDirectSale ? (vehicle.directPrice || vehicle.startingPrice || vehicle.currentBid) : isUpcoming ? askingPrice : effectiveCurrentBid)}
          </span>
        </div>
        {vehicle.buyNowPrice && !isDirectSale && (
          <div className="flex justify-between items-center text-xs mt-2 pt-2 border-t border-gray-200">
            <span className="text-gray-500">{t.buyNow}</span>
            <span className="font-semibold text-gray-900 tabular-nums">₹{formatPrice(vehicle.buyNowPrice)}</span>
          </div>
        )}
        {isLive && effectiveWinningUsername && (
          <div className="flex justify-between items-center text-xs mt-2 pt-2 border-t border-gray-200">
            <span className="text-gray-500">Leading Bidder</span>
            <span className="font-semibold text-gray-900">@{effectiveWinningUsername}</span>
          </div>
        )}
        {vehicle.firstBidderUsername && !isDirectSale && (
          <div className="flex justify-between items-center text-xs mt-1.5 text-gray-500">
            <span>1st Bidder</span>
            <span className="font-medium text-gray-900">@{vehicle.firstBidderUsername}</span>
          </div>
        )}
        {!isDirectSale && (
          <button
            type="button"
            onClick={() => setShowBidHistoryModal(true)}
            className="mt-3 pt-2.5 border-t border-gray-200 w-full flex items-center justify-between text-xs font-semibold text-gray-700 hover:text-gray-900 transition cursor-pointer group"
          >
            <span className="inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-gray-500 group-hover:text-gray-900 transition" />
              <span>{t.bidHistory || 'Bid History'}</span>
            </span>
            <span className="inline-flex items-center gap-1 text-gray-600 group-hover:text-gray-900 tabular-nums">
              <span>
                {isLoadingBidHistory && bidHistory.length === 0
                  ? 'Loading...'
                  : `${bidHistory.length} ${bidHistory.length === 1 ? 'bid' : 'bids'}`}
              </span>
              <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
            </span>
          </button>
        )}
      </div>

      {/* Always-visible Live Bidders Panel (desktop & mobile) */}
      {!isDirectSale && (
        <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
          <div className="px-3.5 py-2.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-gray-700 shrink-0" />
                <span className="text-xs font-bold text-gray-900">Live Bidders</span>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              </div>
              <p className="text-[11px] text-gray-500 tabular-nums truncate mt-0.5">
                Total participants: {totalParticipantsCount} · Active now: {activeViewers}
              </p>
            </div>
            <button
              type="button"
              onClick={toggleBiddersCollapsed}
              aria-label={isBiddersCollapsed ? 'Expand Live Bidders' : 'Collapse Live Bidders'}
              title={isBiddersCollapsed ? 'Expand Live Bidders' : 'Minimize Live Bidders'}
              className="p-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-100 text-gray-600 cursor-pointer shrink-0 transition"
            >
              {isBiddersCollapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
          </div>

          {!isBiddersCollapsed && (
            <div className="p-2.5">
              {displayedLiveBidders.length === 0 ? (
                <p className="text-xs text-gray-400 text-center py-3">
                  No bids placed yet. Be the first to bid!
                </p>
              ) : (
                <>
                  <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
                    {(showAllBidders ? displayedLiveBidders : displayedLiveBidders.slice(0, 10)).map((b, idx) => {
                      const isLeader = idx === 0 && !vehicle.isCompromised && vehicle.dealStatus !== 'cancelled_mutual' && deal?.status !== 'cancelled_mutual';
                      const isMe = Boolean(currentUser?.id && b.userId === currentUser.id);
                      const isAnimated = Boolean(animatedBidderIds[b.userId]);
                      const cachedMatch = allUsers?.find((u) => u.id === b.userId);
                      const avatar = b.avatarUrl || cachedMatch?.avatarUrl || `https://i.pravatar.cc/150?u=${b.userId || b.username}`;
                      const uname = cachedMatch?.username || b.username || 'member';
                      return (
                        <div
                          key={b.userId}
                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border transition-all duration-300 ${
                            isAnimated
                              ? 'bg-emerald-50 border-emerald-400 ring-1 ring-emerald-300 scale-[1.01]'
                              : isLeader
                              ? 'bg-emerald-50/50 border-emerald-200'
                              : 'bg-white border-gray-100 hover:border-gray-200'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <img
                              src={avatar}
                              alt={`@${uname}`}
                              referrerPolicy="no-referrer"
                              className="w-7 h-7 rounded-full object-cover border border-gray-200 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1 flex-wrap">
                                <span className="text-xs font-semibold text-gray-900 truncate">
                                  @{uname}
                                </span>
                                {isMe && (
                                  <span className="text-[10px] bg-gray-100 text-gray-700 px-1.5 py-0.2 rounded font-semibold">
                                    You
                                  </span>
                                )}
                                {isLeader && (
                                  <span className="text-[10px] bg-emerald-600 text-white px-1.5 py-0.2 rounded font-bold">
                                    Leading
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-gray-500 tabular-nums">
                                {formatRelativeAgo(b.timestamp)}
                              </div>
                            </div>
                          </div>
                          <div className="text-xs font-bold text-gray-900 tabular-nums shrink-0">
                            ₹{formatPrice(b.amount)}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {displayedLiveBidders.length > 10 && (
                    <button
                      type="button"
                      onClick={() => setShowAllBidders((prev) => !prev)}
                      className="mt-2 w-full py-1.5 text-[11px] font-semibold text-gray-700 hover:text-gray-900 bg-gray-50 hover:bg-gray-100 rounded-lg border border-gray-200 transition cursor-pointer"
                    >
                      {showAllBidders
                        ? 'Show top 10'
                        : `Show all (${displayedLiveBidders.length})`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {vehicle.isRestricted ? (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 text-center space-y-2">
          <Lock className="w-6 h-6 text-red-600 mx-auto" />
          <h4 className="font-bold text-xs uppercase tracking-wide">
            Listing Temporarily Restricted
          </h4>
          <p className="text-xs text-red-800 leading-relaxed">
            {vehicle.restrictionReason || 'Bidding and direct buying are locked pending administrative review.'}
          </p>
        </div>
      ) : (
        <>
          {/* DIRECT SALE FLOW */}
          {isDirectSale && (
            <div className="space-y-3">
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs text-gray-700 leading-relaxed space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-gray-900">
                  <Tag className="w-3.5 h-3.5" />
                  <span>Direct Fixed Price Sale</span>
                </div>
                <p>
                  Listed at a fixed price of <strong>₹{formatPrice(vehicle.directPrice || vehicle.startingPrice || vehicle.currentBid)}</strong> with no bidding countdown.
                </p>
              </div>

              {!isOwner ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      showToast('success', `Purchase request for ${vehicle.year} ${vehicle.make} ${vehicle.model} sent to @${vehicle.ownerUsername || 'Seller'}.`);
                    }}
                    className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-2.5 rounded-lg text-xs sm:text-sm transition cursor-pointer"
                  >
                    Buy Now (₹{formatPrice(vehicle.directPrice || vehicle.startingPrice || vehicle.currentBid)})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenChat) {
                        onOpenChat(resolvedSeller);
                      } else if (onMessageSeller && vehicle.ownerUsername) {
                        onMessageSeller(vehicle.ownerUsername);
                      }
                    }}
                    className="w-full bg-white hover:bg-gray-50 text-gray-900 font-semibold py-2.5 rounded-lg text-xs border border-gray-200 transition flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <MessageCircle className="w-4 h-4 text-gray-600" />
                    <span>Message Seller @{vehicle.ownerUsername || 'Owner'}</span>
                  </button>
                </div>
              ) : (
                <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 text-center text-xs text-gray-600">
                  <p className="font-semibold text-gray-900 mb-0.5">You own this Direct Sale listing</p>
                  <p>Active in Direct Sales for 90 days.</p>
                </div>
              )}
            </div>
          )}

          {/* UPCOMING AUCTION FLOW */}
          {isUpcoming && (
            <div className="space-y-3">
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs text-gray-700 leading-relaxed space-y-1">
                <div className="font-semibold text-gray-900 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Upcoming Pre-Bidding Active</span>
                </div>
                <p>
                  Join at the asking price of <strong>₹{formatPrice(askingPrice)}</strong>. The latest registered user holds 1st Bidder Priority when live competition starts.
                </p>
              </div>

              {/* Joined Pre-Bidders List */}
              <div className="bg-gray-50 rounded-lg p-3 border border-gray-200">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-gray-900">Participants ({upcomingBids.length})</span>
                  <span className="text-[11px] text-gray-500">Asking Price</span>
                </div>

                {upcomingBids.length === 0 ? (
                  <p className="text-xs text-gray-400 text-center py-2">No pre-bids yet. Be the first to join.</p>
                ) : (
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {upcomingBids.map((b, idx) => {
                      const isLast = idx === upcomingBids.length - 1;
                      const isMe = currentUser && b.userId === currentUser.id;
                      return (
                        <div
                          key={b.userId + idx}
                          className={`flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg border ${
                            isLast
                              ? 'bg-white border-gray-300 text-gray-900 font-semibold'
                              : 'bg-white border-gray-200 text-gray-600'
                          }`}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] text-gray-400">#{idx + 1}</span>
                            <span>@{b.username}</span>
                            {isMe && <span className="text-[10px] bg-gray-100 text-gray-800 px-1.5 rounded font-semibold">You</span>}
                          </div>
                          {isLast ? (
                            <span className="text-[11px] bg-gray-900 text-white font-semibold px-2 py-0.5 rounded">
                              1st Priority
                            </span>
                          ) : (
                            <span className="text-[11px] text-gray-400">Joined</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {currentUser && !currentUser.isVerified && (
                <button
                  type="button"
                  onClick={() => setShowVerificationModal(true)}
                  className="w-full p-2.5 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg flex items-center gap-2.5 text-left transition cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-gray-700 shrink-0" />
                  <div className="flex-1">
                    <p className="text-xs font-semibold text-gray-900">ID Verification Required</p>
                    <p className="text-[11px] text-gray-500">Verify your ID to participate in auctions.</p>
                  </div>
                </button>
              )}

              {hasUserPreBid && isUserLeadingPreBid && (
                <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg text-xs text-green-800">
                  <p className="font-semibold">You hold 1st Bidder Priority at ₹{formatPrice(askingPrice)}.</p>
                </div>
              )}

              {hasUserPreBid && !isUserLeadingPreBid && (
                <div className="p-2.5 bg-gray-50 border border-gray-200 rounded-lg text-xs text-gray-800">
                  <p className="font-semibold">Priority shifted to @{lastPreBidder?.username}. Re-stake below to reclaim priority.</p>
                </div>
              )}

              <button
                type="button"
                onClick={handleUpcomingBidClick}
                className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-2.5 rounded-lg transition text-xs sm:text-sm cursor-pointer"
              >
                {!hasUserPreBid
                  ? `Join Upcoming Auction (₹${formatPrice(askingPrice)})`
                  : isUserLeadingPreBid
                  ? `Re-Confirm 1st Bidder Priority (₹${formatPrice(askingPrice)})`
                  : `Re-Stake 1st Bidder Priority (₹${formatPrice(askingPrice)})`}
              </button>
            </div>
          )}

          {/* LIVE AUCTION FLOW */}
          {isLive && (
            <form onSubmit={handleBidSubmit} className="space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor={`bid-input-${vehicle.id}`} className="font-semibold text-gray-800">
                    Enter Bid Price (₹)
                  </label>
                  <span className="text-gray-500 tabular-nums">
                    Current: <strong className="text-gray-900 font-mono">₹{formatPrice(effectiveCurrentBid)}</strong>
                  </span>
                </div>

                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-gray-500 font-semibold text-sm">₹</span>
                  <input
                    id={`bid-input-${vehicle.id}`}
                    type="text"
                    inputMode="numeric"
                    value={bidInput}
                    onFocus={(e) => {
                      isInputFocusedRef.current = true;
                      const el = e.currentTarget;
                      requestAnimationFrame(() => {
                        try {
                          el.select();
                        } catch {}
                      });
                    }}
                    onBlur={() => {
                      isInputFocusedRef.current = false;
                    }}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/[^0-9]/g, '');
                      setBidInput(cleaned);
                    }}
                    placeholder={`Enter bid (min ₹${formatPrice(effectiveCurrentBid + Math.max(1, serverMinIncrement))})`}
                    className="w-full pl-7 pr-3 py-2 bg-white border border-gray-300 rounded-lg focus:border-red-600 outline-none text-base font-bold text-gray-900 tabular-nums"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] text-gray-500 tabular-nums">
                  <span>
                    {parsedBidAmount >= effectiveCurrentBid + Math.max(1, serverMinIncrement) ? (
                      <span className="text-green-700 font-semibold">
                        +₹{formatPrice(parsedBidAmount - effectiveCurrentBid)} ({(((parsedBidAmount - effectiveCurrentBid) / (effectiveCurrentBid || 1)) * 100).toFixed(2)}%)
                      </span>
                    ) : (
                      <span className="text-red-600 font-medium">
                        Must be at least ₹{formatPrice(effectiveCurrentBid + Math.max(1, serverMinIncrement))}
                      </span>
                    )}
                  </span>
                  <span>
                    Min bump: +₹{formatPrice(Math.max(1, serverMinIncrement))}
                  </span>
                </div>

                {/* Quick Stake Actions: +0.1%, +0.5%, +1%, and Boost */}
                <div className="pt-1 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleQuickBidSelect(quickPct01Amount)}
                    className={`py-1.5 px-2 rounded-lg border text-xs font-semibold transition cursor-pointer tabular-nums flex items-center justify-between gap-1 ${
                      parsedBidAmount === quickPct01Amount
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-200'
                    }`}
                  >
                    <span>+0.1%</span>
                    <span className="font-mono text-[11px]">₹{formatPrice(quickPct01Amount)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleQuickBidSelect(quickPct05Amount)}
                    className={`py-1.5 px-2 rounded-lg border text-xs font-semibold transition cursor-pointer tabular-nums flex items-center justify-between gap-1 ${
                      parsedBidAmount === quickPct05Amount
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-200'
                    }`}
                  >
                    <span>+0.5%</span>
                    <span className="font-mono text-[11px]">₹{formatPrice(quickPct05Amount)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleQuickBidSelect(quickPct10Amount)}
                    className={`py-1.5 px-2 rounded-lg border text-xs font-semibold transition cursor-pointer tabular-nums flex items-center justify-between gap-1 ${
                      parsedBidAmount === quickPct10Amount
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-200'
                    }`}
                  >
                    <span>+1%</span>
                    <span className="font-mono text-[11px]">₹{formatPrice(quickPct10Amount)}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleQuickBidSelect(quickBoostAmount)}
                    title="Boost (+2%)"
                    className={`py-1.5 px-2 rounded-lg border text-xs font-semibold transition cursor-pointer tabular-nums flex items-center justify-between gap-1 ${
                      parsedBidAmount === quickBoostAmount
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-200'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <TrendingUp className="w-3 h-3" />
                      <span>Boost</span>
                    </span>
                    <span className="font-mono text-[11px]">₹{formatPrice(quickBoostAmount)}</span>
                  </button>
                </div>
              </div>

              {/* 1-Click Fast Bidding Mode Toggle */}
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-gray-700 shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-gray-900">1-Click Fast Bidding</span>
                      {oneClickBidEnabled && (
                        <span className="text-[10px] bg-green-50 text-green-700 border border-green-200 font-semibold px-1.5 py-0.2 rounded">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-500">Instant bid on every click</p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={oneClickBidEnabled}
                    onChange={(e) => toggleOneClickBid(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-red-600"></div>
                </label>
              </div>

              {needsMinWalletDeposit && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg space-y-2">
                  <div className="flex items-start gap-2 text-xs text-amber-900">
                    <Wallet className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span className="font-semibold leading-snug">
                      Add at least ₹30 to your wallet to start bidding
                    </span>
                  </div>
                  {onNavigateWallet && (
                    <button
                      type="button"
                      onClick={onNavigateWallet}
                      className="w-full py-1.5 px-3 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      <span>Open Wallet</span>
                    </button>
                  )}
                </div>
              )}

              {currentUser && !currentUser.isVerified && currentUser.role !== 'admin' && (
                <button
                  type="button"
                  onClick={() => setShowVerificationModal(true)}
                  className="w-full p-2.5 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-lg flex items-center gap-2.5 text-left transition cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-gray-700 shrink-0" />
                  <div>
                    <p className="text-xs font-semibold text-gray-900">ID Verification Required</p>
                    <p className="text-[11px] text-gray-500">Verify your PAN or National ID to bid.</p>
                  </div>
                </button>
              )}

              {currentUser && (currentUser.isVerified || currentUser.role === 'admin') && !needsMinWalletDeposit && (
                <div className="px-3 py-1.5 bg-green-50 border border-green-200 rounded-lg flex items-center gap-1.5 text-xs text-green-800 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5 text-green-600" />
                  <span>Verified Bidder — Live bidding authorized</span>
                </div>
              )}

              {bidFeedback && (
                <div
                  className={`p-2.5 rounded-lg border text-xs font-medium space-y-1.5 ${
                    bidFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  <div>{bidFeedback.text}</div>
                  {bidFeedback.showWalletBtn && onNavigateWallet && (
                    <button
                      type="button"
                      onClick={onNavigateWallet}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-semibold text-[11px] cursor-pointer"
                    >
                      <Wallet className="w-3 h-3" />
                      <span>Open Wallet</span>
                    </button>
                  )}
                </div>
              )}

              {oneClickBidEnabled ? (
                <button
                  type="button"
                  onClick={() => handleBidSubmit()}
                  className="w-full bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-semibold py-2.5 rounded-lg transition text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer tabular-nums"
                >
                  {pendingBidCount > 0 ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Bidding… (₹{formatPrice(parsedBidAmount)})</span>
                    </>
                  ) : (
                    <>
                      <Zap className="w-4 h-4" />
                      <span>Place Bid: ₹{formatPrice(parsedBidAmount)}</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="submit"
                  className="w-full bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-semibold py-2.5 rounded-lg transition text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer tabular-nums"
                >
                  {pendingBidCount > 0 ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Bidding…</span>
                    </>
                  ) : (
                    <span>{t.placeBid}: ₹{formatPrice(parsedBidAmount)}</span>
                  )}
                </button>
              )}
            </form>
          )}

          {/* CONCLUDED / SOLD FLOW */}
          {isEnded && (() => {
            const isCompromised = Boolean(
              vehicle.isCompromised ||
                vehicle.dealStatus === 'cancelled_mutual' ||
                deal?.status === 'cancelled_mutual'
            );
            const isDealParty = Boolean(
              currentUser &&
                (currentUser.id === vehicle.winningUserId ||
                  currentUser.id === vehicle.ownerId ||
                  deal?.buyerId === currentUser.id ||
                  deal?.sellerId === currentUser.id)
            );
            const hasWinner = Boolean(vehicle.winningUserId || vehicle.status === 'Sold');
            const isTerminalDeal = Boolean(
              isCompromised ||
                (deal &&
                  ['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(
                    deal.status
                  ))
            );
            const pendingAgreeFromOther = Boolean(
              currentUser &&
                deal?.mutualCancelRequestedBy &&
                deal.mutualCancelRequestedBy !== currentUser.id &&
                !isTerminalDeal
            );

            const handleAuctionCancelSubmit = async (
              action: 'request_mutual' | 'agree_mutual' | 'withdraw_mutual' | 'one_sided'
            ) => {
              if (cancelActionLoading) return;
              setCancelActionLoading(true);
              setCancelFeedback(null);
              try {
                const res = await authFetch(`/api/deals/${encodeURIComponent(vehicle.id)}/cancel`, {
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
                  throw new Error(data?.error || 'Could not update auction cancellation.');
                }
                if (data.deal) {
                  onDealUpdated?.(data.deal);
                }
                if (action === 'agree_mutual') {
                  confirmedStateRef.current.winningUserId = undefined;
                  confirmedStateRef.current.winningUsername = undefined;
                  onUpdateVehicle?.({
                    isCompromised: true,
                    dealStatus: 'cancelled_mutual',
                    compromisedAt: Date.now(),
                    status: 'Ended' as any,
                    isConcluded: true,
                    winningUserId: undefined,
                    winningUsername: undefined,
                    userBidStatus: undefined,
                    finalSoldPrice: undefined,
                    ...({ winningBidderId: undefined } as any),
                  });
                } else if (action === 'one_sided') {
                  onUpdateVehicle?.({ dealStatus: 'under_review' });
                }
                setCancelExplanation('');
                setCancelVehicleCondition('');
                setShowCancelAuctionModal(false);
                showToast(
                  'success',
                  action === 'agree_mutual'
                    ? 'Auction marked Compromised and any paid protection fee was refunded.'
                    : action === 'request_mutual'
                    ? 'Mutual cancellation request sent to the other party.'
                    : action === 'withdraw_mutual'
                    ? 'Mutual cancellation request withdrawn.'
                    : 'Submitted for admin review.'
                );
              } catch (err: any) {
                const msg = err?.message || 'Action failed.';
                setCancelFeedback({ type: 'error', text: msg });
                showToast('error', msg);
              } finally {
                setCancelActionLoading(false);
              }
            };

            return (
              <div className="space-y-3">
                <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 text-center space-y-2">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <span className="text-sm font-bold text-gray-900">Auction Concluded</span>
                    {isCompromised && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-amber-50 text-amber-900 border-amber-200">
                        Compromised
                      </span>
                    )}
                  </div>
                  {isCompromised ? (
                    <div className="text-xs text-amber-800 font-semibold">
                      Mutually cancelled (Compromised) by winner and seller
                    </div>
                  ) : vehicle.winningUsername ? (
                    <div className="text-xs text-green-700 font-semibold tabular-nums">
                      Won by @{vehicle.winningUsername} for ₹{formatPrice(vehicle.currentBid || vehicle.startingPrice)}
                    </div>
                  ) : (
                    <div className="text-xs text-gray-500">Ended without winning bidder</div>
                  )}
                  {currentUser && vehicle.winningUserId === currentUser.id && !isCompromised && (
                    <div className="bg-green-50 border border-green-200 text-green-800 text-xs font-semibold py-1.5 px-3 rounded-lg inline-flex items-center gap-1.5">
                      <Trophy className="w-3.5 h-3.5" />
                      <span>You Won This Auction</span>
                    </div>
                  )}
                  {currentUser && !isCompromised && vehicle.winningUserId && vehicle.winningUserId !== currentUser.id && (vehicle.liveParticipants || []).includes(currentUser.id) && (
                    <div className="bg-red-50 text-red-700 text-xs font-semibold py-1.5 px-3 rounded-lg border border-red-200 inline-flex items-center gap-1.5">
                      <X className="w-3.5 h-3.5" />
                      <span>You Were Outbid</span>
                    </div>
                  )}
                </div>

                {currentUser && deal && (deal.buyerId === currentUser.id || deal.sellerId === currentUser.id) && (() => {
                  const dealProtected = isDealProtected(deal);
                  const availBal = Math.max(0, Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0));
                  const insufficientBal = availBal < Number(deal.fee || 0);
                  const countdown = formatCountdown48h(deal.feeDeadlineAt);
                  const badge = getDealStatusLabel(deal.status);
                  return (
                    <div
                      className={`rounded-lg p-3.5 space-y-2.5 text-left border ${
                        dealProtected ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50/80 border-amber-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-gray-900 inline-flex items-center gap-1.5">
                          <ShieldCheck className={`w-4 h-4 ${dealProtected ? 'text-emerald-700' : 'text-amber-700'}`} />
                          <span>Deal Assurance</span>
                        </span>
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${badge.tone}`}>
                          {badge.text}
                        </span>
                      </div>
                      {dealProtected ? (
                        <div className="space-y-2">
                          <p className="text-xs font-medium text-emerald-900">
                            {PROTECTED_MODE_BADGE_TEXT}
                          </p>
                          {onOpenDeal && (
                            <button
                              type="button"
                              onClick={() => onOpenDeal(deal)}
                              className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-semibold py-2 px-3 rounded-lg text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              <span>Open Protected Deal & Chat</span>
                            </button>
                          )}
                        </div>
                      ) : !isTerminalDeal ? (
                        <>
                          <p className="text-xs text-gray-800 leading-relaxed">
                            {formatDealFeePrompt(deal.fee)}
                          </p>
                          <div className="text-[11px] font-semibold text-amber-900">
                            48h window: {countdown.label} · Only buyer OR seller pays once
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {insufficientBal && onNavigateWallet ? (
                              <button
                                type="button"
                                onClick={onNavigateWallet}
                                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-semibold py-2 px-3 rounded-lg text-xs transition cursor-pointer"
                              >
                                Add money to wallet
                              </button>
                            ) : onPayDealFee ? (
                              <button
                                type="button"
                                disabled={countdown.expired}
                                onClick={() => void onPayDealFee(deal)}
                                className="flex-1 bg-gray-900 hover:bg-black disabled:opacity-50 text-white font-semibold py-2 px-3 rounded-lg text-xs transition cursor-pointer"
                              >
                                Pay 0.047% (₹{Number(deal.fee).toLocaleString('en-IN')})
                              </button>
                            ) : null}
                            {onOpenDeal && (
                              <button
                                type="button"
                                onClick={() => onOpenDeal(deal)}
                                className="px-3 py-2 bg-white hover:bg-gray-50 border border-amber-300 text-gray-900 font-semibold rounded-lg text-xs transition cursor-pointer"
                              >
                                Chat / Open Deal
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        onOpenDeal && (
                          <button
                            type="button"
                            onClick={() => onOpenDeal(deal)}
                            className="w-full bg-gray-900 hover:bg-black text-white font-semibold py-2 px-3 rounded-lg text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>View Deal Summary</span>
                          </button>
                        )
                      )}
                    </div>
                  );
                })()}

                {/* Winner & Seller Only: Cancel this auction / Agree to Mutual Cancel */}
                {isDealParty && hasWinner && !isTerminalDeal && (
                  <div className="bg-white border border-gray-200 rounded-lg p-3.5 space-y-2.5 text-left">
                    {pendingAgreeFromOther ? (
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-gray-900">Mutual Cancellation Requested</div>
                        <p className="text-xs text-gray-600">
                          The other party requested to cancel this auction mutually. If you agree, status becomes Compromised and any paid protection fee is refunded.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={cancelActionLoading}
                            onClick={() => void handleAuctionCancelSubmit('agree_mutual')}
                            className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold py-2 px-3 rounded-lg text-xs transition cursor-pointer"
                          >
                            {cancelActionLoading ? 'Saving...' : 'Agree'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCancelFeedback(null);
                              setShowCancelAuctionModal(true);
                            }}
                            className="px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-800 text-xs font-semibold cursor-pointer"
                          >
                            Options
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {deal?.mutualCancelRequestedBy === currentUser?.id && (
                          <p className="text-[11px] text-amber-800 font-medium">
                            You requested mutual cancellation. Waiting for the other party to tap Agree.
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setCancelFeedback(null);
                            setShowCancelAuctionModal(true);
                          }}
                          className="w-full py-2 px-3 rounded-lg border border-red-200 bg-red-50/70 hover:bg-red-100/70 text-red-700 text-xs font-semibold transition cursor-pointer"
                        >
                          Cancel this auction
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {showCancelAuctionModal && (
                  <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
                    <div
                      className="absolute inset-0 bg-black/55 backdrop-blur-xs"
                      onClick={() => !cancelActionLoading && setShowCancelAuctionModal(false)}
                    />
                    <div className="relative bg-white rounded-xl border border-gray-200 shadow-xl max-w-md w-full p-5 space-y-4 text-left">
                      <div className="flex items-center justify-between border-b border-gray-200 pb-3">
                        <h4 className="text-base font-bold text-gray-900">Cancel this auction</h4>
                        <button
                          type="button"
                          onClick={() => setShowCancelAuctionModal(false)}
                          className="text-gray-400 hover:text-gray-700 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      {cancelFeedback && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
                          {cancelFeedback.text}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => setCancelMode('mutual')}
                          className={`py-2 px-3 rounded-lg border font-semibold cursor-pointer ${
                            cancelMode === 'mutual'
                              ? 'bg-gray-900 text-white border-gray-900'
                              : 'bg-white text-gray-700 border-gray-200'
                          }`}
                        >
                          Mutual Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => setCancelMode('one_sided')}
                          className={`py-2 px-3 rounded-lg border font-semibold cursor-pointer ${
                            cancelMode === 'one_sided'
                              ? 'bg-red-600 text-white border-red-600'
                              : 'bg-white text-gray-700 border-gray-200'
                          }`}
                        >
                          One-Sided Dispute
                        </button>
                      </div>

                      {cancelMode === 'mutual' ? (
                        <div className="space-y-3 text-xs">
                          <p className="text-gray-600 leading-relaxed">
                            No explanation needed. If both buyer and seller agree, this auction is marked <strong>Compromised</strong> and any paid protection fee is refunded to whoever paid it.
                          </p>
                          {deal?.mutualCancelRequestedBy === currentUser?.id ? (
                            <button
                              type="button"
                              disabled={cancelActionLoading}
                              onClick={() => void handleAuctionCancelSubmit('withdraw_mutual')}
                              className="w-full py-2.5 px-4 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-900 font-semibold cursor-pointer"
                            >
                              {cancelActionLoading ? 'Updating...' : 'Withdraw Mutual Cancel Request'}
                            </button>
                          ) : pendingAgreeFromOther ? (
                            <button
                              type="button"
                              disabled={cancelActionLoading}
                              onClick={() => void handleAuctionCancelSubmit('agree_mutual')}
                              className="w-full py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                            >
                              {cancelActionLoading ? 'Saving...' : 'Agree'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={cancelActionLoading}
                              onClick={() => void handleAuctionCancelSubmit('request_mutual')}
                              className="w-full py-2.5 px-4 rounded-lg bg-gray-900 hover:bg-black text-white font-semibold cursor-pointer"
                            >
                              {cancelActionLoading ? 'Requesting...' : 'Request Mutual Cancel'}
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-3 text-xs">
                          <p className="text-gray-600">
                            Moves the deal to Admin Review. Auksion reviews both sides, decides fault, and refunds the non-at-fault party&apos;s paid fee.
                          </p>
                          <div>
                            <label className="block font-medium text-gray-700 mb-1">Reason</label>
                            <select
                              value={cancelReason}
                              onChange={(e) => setCancelReason(e.target.value)}
                              className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                            >
                              <option value="Vehicle condition mismatch">Vehicle condition mismatch</option>
                              <option value="Documentation or RC issue">Documentation or RC issue</option>
                              <option value="Counterparty unresponsive">Counterparty unresponsive</option>
                              <option value="Payment or financing issue">Payment or financing issue</option>
                              <option value="Price or handover disagreement">Price or handover disagreement</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                          <div>
                            <label className="block font-medium text-gray-700 mb-1">Vehicle Condition Note (optional)</label>
                            <input
                              type="text"
                              value={cancelVehicleCondition}
                              onChange={(e) => setCancelVehicleCondition(e.target.value)}
                              placeholder="Any condition mismatch details..."
                              className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-900"
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-gray-700 mb-1">Brief Explanation</label>
                            <textarea
                              rows={2}
                              value={cancelExplanation}
                              onChange={(e) => setCancelExplanation(e.target.value)}
                              placeholder="Explain why you want to cancel (min 5 chars)..."
                              className="w-full rounded-lg border border-gray-200 bg-white p-2.5 text-xs text-gray-900"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={cancelActionLoading || cancelExplanation.trim().length < 5}
                            onClick={() => void handleAuctionCancelSubmit('one_sided')}
                            className="w-full py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                          >
                            {cancelActionLoading ? 'Submitting...' : 'Submit for Admin Review'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {isOwner && isUnsoldAuction && onConvertToDirectSale && (
                  <div className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 space-y-2.5 text-left">
                    <div>
                      <h4 className="text-xs font-bold text-gray-900">Unsold in Auction?</h4>
                      <p className="text-xs text-gray-500 mt-0.5">
                        Shift this vehicle to Direct Sale at a fixed price for 90 days.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDirectShiftModal(true)}
                      className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-2 px-3 rounded-lg text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Tag className="w-3.5 h-3.5" />
                      <span>Shift to Direct Sale</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </>
      )}

      <div className="pt-4 border-t border-gray-200">
        <h4 className="font-semibold text-gray-900 text-xs mb-2.5">{t.saleStatus}</h4>
        <div className="space-y-2 text-xs bg-gray-50 p-3 rounded-lg border border-gray-200">
          <div className="flex justify-between">
            <span className="text-gray-500">{t.saleDate}</span>
            <span className="text-gray-900 font-medium">{isUpcoming ? 'Scheduled' : 'Active'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">{isUpcoming ? 'Auction Starts' : t.timeLeft}</span>
            <span className={`font-semibold tabular-nums ${isEnded ? 'text-gray-500' : 'text-gray-900'}`}>
              {currentTimeLeft}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Location</span>
            <span className="text-gray-900 font-medium">{vehicle.location}</span>
          </div>
        </div>
        {currentUser && onMarkSold && vehicle.status !== 'Sold' && (currentUser.role === 'admin' || currentUser.id === vehicle.ownerId) && (
          <button
            type="button"
            onClick={onMarkSold}
            className="mt-3 w-full bg-gray-900 hover:bg-black text-white font-semibold py-2 rounded-lg transition text-xs cursor-pointer"
          >
            Close Auction & Mark as Sold
          </button>
        )}
      </div>
    </div>
  );

  if (vehicle.isDeleted) {
    return (
      <div className="max-w-xl mx-auto px-4 py-12">
        <div className="bg-white rounded-xl border border-gray-200 p-6 text-center space-y-3 shadow-xs">
          <AlertTriangle className="w-8 h-8 text-gray-400 mx-auto" />
          <h2 className="text-base font-bold text-gray-900">This vehicle listing has been removed</h2>
          <p className="text-xs text-gray-500">
            The listing is no longer available on the marketplace.
          </p>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t.backToSearch || 'Back to Listings'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
      {/* Top Header Row */}
      <div className="flex items-center justify-between mb-4 gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-gray-700 hover:text-gray-900 font-semibold text-xs transition bg-white hover:bg-gray-50 px-3 py-2 rounded-lg border border-gray-200 shadow-xs cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{t.backToSearch}</span>
        </button>

        <button
          type="button"
          onClick={handleSharePost}
          className="inline-flex items-center gap-1.5 text-gray-700 hover:text-gray-900 font-semibold text-xs bg-white hover:bg-gray-50 px-3 py-2 rounded-lg border border-gray-200 shadow-xs transition cursor-pointer"
        >
          <Share2 className="w-3.5 h-3.5" />
          <span>Share</span>
        </button>
      </div>

      {inlineToast && (
        <div
          className={`pointer-events-none mb-4 px-4 py-2.5 rounded-lg border text-xs font-medium flex items-center justify-between ${
            inlineToast.type === 'success'
              ? 'bg-green-50 border-green-200 text-green-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{inlineToast.text}</span>
          <button type="button" onClick={() => setInlineToast(null)} className="pointer-events-auto cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column */}
        <div className="lg:col-span-2 space-y-4">
          {/* Main Gallery */}
          <div
            className="p-2.5 rounded-lg bg-white shadow-xs border border-gray-200"
            onMouseEnter={() => setIsAutoScrollPaused(true)}
            onMouseLeave={() => setIsAutoScrollPaused(false)}
          >
            <div
              className="relative w-full aspect-[16/10] sm:aspect-[16/9] min-h-[280px] sm:min-h-[400px] bg-gray-950 rounded-lg overflow-hidden flex items-center justify-center group select-none touch-pan-y"
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
            >
              <img
                key={mainImage}
                src={mainImage}
                className={`relative z-10 w-full h-full transition-all duration-300 cursor-pointer ${
                  fitMode === 'contain' ? 'object-contain' : 'object-cover object-center'
                }`}
                alt={`${vehicle.year} ${vehicle.make} ${vehicle.model}`}
                onClick={() => setIsLightboxOpen(true)}
              />

              {/* Top Controls */}
              <div className="absolute top-2.5 left-2.5 right-2.5 z-20 flex items-center justify-between pointer-events-none">
                <div className="pointer-events-auto flex items-center gap-1.5">
                  <span className="bg-black/65 text-white text-xs font-medium px-2.5 py-1 rounded-lg tabular-nums">
                    {currentImageIndex + 1} / {galleryImages.length}
                  </span>
                  {galleryImages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setIsAutoScrollPaused(!isAutoScrollPaused)}
                      className="bg-black/65 hover:bg-black/85 text-white text-xs font-medium px-2.5 py-1 rounded-lg transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      {isAutoScrollPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                      <span>{isAutoScrollPaused ? 'Play' : 'Auto'}</span>
                    </button>
                  )}
                </div>
                <div className="pointer-events-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFitMode(fitMode === 'contain' ? 'cover' : 'contain')}
                    className="bg-black/65 hover:bg-black/85 text-white text-xs font-medium px-2.5 py-1 rounded-lg transition inline-flex items-center gap-1 cursor-pointer"
                  >
                    {fitMode === 'contain' ? <Maximize2 className="w-3 h-3" /> : <Minimize2 className="w-3 h-3" />}
                    <span>{fitMode === 'contain' ? 'Fit' : 'Fill'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsLightboxOpen(true)}
                    className="bg-black/65 hover:bg-black/85 text-white text-xs font-medium px-2.5 py-1 rounded-lg transition inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ZoomIn className="w-3 h-3" />
                    <span>Enlarge</span>
                  </button>
                </div>
              </div>

              {galleryImages.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={handlePrevImage}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/60 hover:bg-black/85 text-white flex items-center justify-center transition cursor-pointer"
                    aria-label="Previous Image"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleNextImage}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/60 hover:bg-black/85 text-white flex items-center justify-center transition cursor-pointer"
                    aria-label="Next Image"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>

            {/* Thumbnails */}
            <div
              ref={thumbnailContainerRef}
              className="flex gap-2 mt-2.5 overflow-x-auto pb-1 scroll-smooth"
            >
              {galleryImages.map((imgUrl, i) => (
                <div
                  key={i}
                  ref={(el) => { thumbnailRefs.current[i] = el; }}
                  onClick={() => {
                    setMainImage(imgUrl);
                    setIsAutoScrollPaused(true);
                    setTimeout(() => setIsAutoScrollPaused(false), 5000);
                  }}
                  className={`relative h-16 w-24 rounded-lg overflow-hidden border-2 cursor-pointer transition shrink-0 bg-gray-900 ${
                    mainImage === imgUrl ? 'border-red-600 opacity-100' : 'border-transparent opacity-70 hover:opacity-100'
                  }`}
                >
                  <img src={imgUrl} className="w-full h-full object-cover" alt={`Thumbnail ${i + 1}`} />
                </div>
              ))}

              {canViewPrivateRc && (authorizedRcImageSrc || privateRcDetails?.hasRcImage) && (
                <div
                  onClick={() => setShowRcModal(true)}
                  className="relative h-16 w-24 rounded-lg overflow-hidden border border-gray-300 bg-gray-100 cursor-pointer transition shrink-0 group"
                  title="View Registration Card"
                >
                  {authorizedRcImageSrc ? (
                    <img src={authorizedRcImageSrc} className="w-full h-full object-cover opacity-75 group-hover:opacity-100" alt="RC Card" />
                  ) : (
                    <div className="w-full h-full bg-gray-200" />
                  )}
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                    <span className="bg-white text-gray-900 text-[10px] font-bold px-1.5 py-0.5 rounded inline-flex items-center gap-0.5">
                      <FileText className="w-3 h-3" /> RC
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Action Bar: Likes, Saves, Views */}
          <div className="p-3 rounded-lg bg-white border border-gray-200 shadow-xs flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <div className={`inline-flex items-center rounded-lg border overflow-hidden ${
                isLiked ? 'bg-red-50 border-red-200 text-red-700' : 'bg-white border-gray-200 text-gray-700'
              }`}>
                <button
                  type="button"
                  onClick={handleToggleLike}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold cursor-pointer hover:bg-gray-50/50"
                >
                  <Heart className={`w-4 h-4 ${isLiked ? 'fill-red-600 text-red-600' : 'text-gray-500'}`} />
                  <span>{isLiked ? 'Liked' : 'Like'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEngagementModal({ type: 'likes' })}
                  className="px-2.5 py-1.5 text-xs font-bold border-l border-gray-200 cursor-pointer hover:bg-gray-50 tabular-nums"
                >
                  {likesCount}
                </button>
              </div>

              <div className={`inline-flex items-center rounded-lg border overflow-hidden ${
                isWishlisted ? 'bg-gray-900 border-gray-900 text-white' : 'bg-white border-gray-200 text-gray-700'
              }`}>
                <button
                  type="button"
                  onClick={handleToggleWishlist}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  <Bookmark className={`w-4 h-4 ${isWishlisted ? 'fill-white text-white' : 'text-gray-500'}`} />
                  <span>{isWishlisted ? 'Saved' : 'Save'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEngagementModal({ type: 'wishlist' })}
                  className={`px-2.5 py-1.5 text-xs font-bold border-l cursor-pointer tabular-nums ${
                    isWishlisted ? 'border-gray-700' : 'border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  {wishlistCount}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setEngagementModal({ type: 'views' })}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 px-3 py-1.5 rounded-lg border border-gray-200 cursor-pointer tabular-nums"
            >
              <Eye className="w-4 h-4 text-gray-500" />
              <span>{viewsCount} views</span>
            </button>
          </div>

          {vehicle.isRestricted && (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-bold text-sm">Listing Restricted by Platform Admin</strong>
                <p className="text-xs text-red-800 mt-0.5">
                  {vehicle.restrictionReason || 'Bidding and direct sales are locked pending inspection or verification.'}
                </p>
              </div>
            </div>
          )}

          {/* Mobile Bidding Box */}
          <div className="block lg:hidden">
            {renderBiddingCard()}
          </div>

          {/* Seller Profile Banner */}
          {vehicle.ownerUsername && (
            <div className="rounded-lg p-4 flex items-center justify-between gap-3 border border-gray-200 bg-white shadow-xs">
              <div
                onClick={() => onViewProfile && onViewProfile(resolvedSeller)}
                className="flex items-center gap-3 cursor-pointer group flex-1 min-w-0"
              >
                <img
                  src={resolvedSeller.avatarUrl}
                  alt={vehicle.ownerUsername}
                  className="w-11 h-11 rounded-full object-cover border border-gray-200 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-bold text-gray-900 group-hover:text-red-600 transition-colors truncate">
                      @{vehicle.ownerUsername}
                    </span>
                    {resolvedSeller.isVerified && (
                      <ShieldCheck className="w-4 h-4 text-green-600 shrink-0" />
                    )}
                    {sellerFollowsMe && (
                      <span className="text-[11px] bg-gray-100 text-gray-700 font-medium px-1.5 py-0.5 rounded border border-gray-200">
                        Subscribed to you
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 truncate">
                    {resolvedSeller.fullName} • {resolvedSeller.followers || 0} subscribers
                  </p>
                </div>
              </div>

              {!isOwner && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenChat) {
                        onOpenChat(resolvedSeller);
                      } else if (onMessageSeller && vehicle.ownerUsername) {
                        onMessageSeller(vehicle.ownerUsername);
                      }
                    }}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-white hover:bg-gray-50 text-gray-900 border border-gray-200 transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageCircle className="w-3.5 h-3.5 text-gray-600" />
                    <span>Chat</span>
                  </button>

                  {onFollowToggle && (
                    <button
                      type="button"
                      onClick={() => onFollowToggle(resolvedSeller)}
                      disabled={isFollowLoading}
                      className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition flex items-center gap-1 cursor-pointer ${
                        isFollowingSeller
                          ? 'bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-200'
                          : 'bg-red-600 hover:bg-red-700 text-white'
                      }`}
                    >
                      {isFollowingSeller ? (
                        <span>Subscribed</span>
                      ) : (
                        <>
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>{sellerFollowsMe ? 'Subscribe Back' : 'Subscribe'}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Vehicle Information */}
          <div className="bg-white rounded-lg border border-gray-200 shadow-xs overflow-hidden">
            <div className="bg-gray-50 px-4 py-3 border-b border-gray-200">
              <h2 className="text-sm font-bold text-gray-900">{t.vehicleSpecs}</h2>
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
              <div className="flex justify-between border-b border-gray-100 pb-2 items-center">
                <span className="text-gray-500">Stock Number</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-semibold text-gray-900 bg-gray-100 border border-gray-200 px-2 py-0.5 rounded">
                    #{vehicle.stockNumber || (vehicle.id ? vehicle.id.slice(-8) : 'N/A')}
                  </span>
                  {vehicle.stockNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(vehicle.stockNumber!);
                        setCopiedStock(true);
                        setTimeout(() => setCopiedStock(false), 2000);
                      }}
                      className="text-xs text-gray-600 hover:text-gray-900 bg-gray-100 px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedStock ? <Check className="w-3 h-3 text-green-600" /> : <Copy className="w-3 h-3" />}
                    </button>
                  )}
                </div>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.vin}</span>
                <span className="font-mono text-gray-900">{vehicle.vin}</span>
              </div>
              {vehicle.ownerUsername && (
                <div
                  className="flex justify-between border-b border-gray-100 pb-2 cursor-pointer hover:text-red-600"
                  onClick={() => onViewProfile && onViewProfile(resolvedSeller)}
                >
                  <span className="text-gray-500">Listed By</span>
                  <span className="font-semibold text-gray-900">@{vehicle.ownerUsername}</span>
                </div>
              )}
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.odometer}</span>
                <span className="font-semibold text-gray-900 tabular-nums">{(vehicle.odometer || 0).toLocaleString()} mi</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.primaryDamage}</span>
                <span className="font-semibold text-gray-900">{vehicle.primaryDamage}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.secondaryDamage}</span>
                <span className="font-medium text-gray-900">{vehicle.secondaryDamage || 'N/A'}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.engine}</span>
                <span className="font-medium text-gray-900">{vehicle.engine}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.topSpeed}</span>
                <span className="font-medium text-gray-900">{vehicle.topSpeed || 'N/A'}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.mpg}</span>
                <span className="font-medium text-gray-900">{vehicle.mpg || 'N/A'}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">Drive</span>
                <span className="font-medium text-gray-900">{vehicle.drive}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">Transmission</span>
                <span className="font-medium text-gray-900">{vehicle.transmission}</span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2">
                <span className="text-gray-500">{t.keys}</span>
                <span className={`font-semibold ${vehicle.hasKeys ? 'text-green-700' : 'text-red-600'}`}>
                  {vehicle.hasKeys ? 'Yes' : 'No'}
                </span>
              </div>
              <div className="flex justify-between border-b border-gray-100 pb-2 items-center">
                <span className="text-gray-500">Registration Card (RC)</span>
                {vehicle.hasRegistrationCard ? (
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-green-700 bg-green-50 px-2 py-0.5 rounded border border-green-200 inline-flex items-center gap-1">
                      <Check className="w-3 h-3" /> Available
                    </span>
                    {canViewPrivateRc && (authorizedRcImageSrc || privateRcDetails?.hasRcImage) && (
                      <button
                        type="button"
                        onClick={() => setShowRcModal(true)}
                        className="text-xs font-semibold text-gray-900 bg-gray-100 hover:bg-gray-200 px-2 py-0.5 rounded border border-gray-200 cursor-pointer"
                      >
                        View RC
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="font-medium text-gray-600 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                    Not Available
                  </span>
                )}
              </div>
              {canViewPrivateRc && authorizedVehicleNumber && (
                <div className="flex justify-between border-b border-gray-100 pb-2">
                  <span className="text-gray-500">Vehicle Number</span>
                  <span className="font-mono font-semibold text-gray-900">{authorizedVehicleNumber}</span>
                </div>
              )}
              {canViewPrivateRc && authorizedRcNumber && (
                <div className="flex justify-between border-b border-gray-100 pb-2">
                  <span className="text-gray-500">RC Number</span>
                  <span className="font-mono font-semibold text-gray-900">{authorizedRcNumber}</span>
                </div>
              )}
            </div>

            {vehicle.description && (
              <div className="px-4 pb-4 pt-1">
                <h3 className="font-semibold text-gray-900 mb-1.5 text-xs">{t.sellerDesc}</h3>
                <div className="bg-gray-50 p-3 rounded-lg border border-gray-200 text-gray-700 text-xs leading-relaxed">
                  {vehicle.description}
                </div>
              </div>
            )}
          </div>

          {/* AI Analysis Section */}
          <div className="rounded-lg shadow-xs border border-gray-200 bg-white overflow-hidden">
            <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex justify-between items-center">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-gray-700" />
                <h2 className="text-sm font-bold text-gray-900">{t.aiInsight}</h2>
              </div>
              {!analysis && (
                <button
                  type="button"
                  onClick={handleGenerateAnalysis}
                  disabled={isLoadingAnalysis}
                  className="text-xs font-semibold bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg transition disabled:opacity-50 cursor-pointer"
                >
                  {isLoadingAnalysis ? t.analyzing : t.generateReport}
                </button>
              )}
            </div>
            <div className="p-4 text-xs">
              {!analysis && !isLoadingAnalysis && (
                <p className="text-gray-500 text-center py-2">
                  Generate an inspection report for condition insights and repair estimates.
                </p>
              )}
              {isLoadingAnalysis && (
                <div className="animate-pulse space-y-2">
                  <div className="h-3 bg-gray-200 rounded w-3/4" />
                  <div className="h-3 bg-gray-200 rounded w-full" />
                  <div className="h-3 bg-gray-200 rounded w-5/6" />
                </div>
              )}
              {analysis && (
                <div className="text-gray-700 bg-gray-50 p-3 rounded-lg border border-gray-200 leading-relaxed space-y-1.5">
                  {analysis.split('\n').map((line, idx) => {
                    const parts = line.split(/(\*\*.*?\*\*)/g);
                    return (
                      <p key={idx} className="m-0 min-h-[1em]">
                        {parts.map((part, pIdx) =>
                          part.startsWith('**') && part.endsWith('**') && part.length > 4
                            ? <strong key={pIdx}>{part.slice(2, -2)}</strong>
                            : <React.Fragment key={pIdx}>{part}</React.Fragment>
                        )}
                      </p>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Desktop Bidding Card */}
        <div className="hidden lg:block space-y-4">
          {renderBiddingCard()}
        </div>
      </div>

      {/* Bid Confirmation Modal */}
      {showBidModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-lg p-6 max-w-md w-full shadow-lg border border-gray-200">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-lg bg-red-50 border border-red-200 flex items-center justify-center text-red-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-gray-900">Confirm Your Bid</h3>
                <p className="text-xs text-gray-500">Review your bid before submitting</p>
              </div>
            </div>

            <div className="bg-gray-50 rounded-lg p-4 mb-4 space-y-2.5 border border-gray-200 text-xs">
              <div className="flex justify-between items-center pb-2 border-b border-gray-200">
                <span className="text-gray-500">Vehicle</span>
                <span className="font-semibold text-gray-900 text-right">{vehicle.year} {vehicle.make} {vehicle.model}</span>
              </div>
              <div className="flex justify-between items-center pb-2 border-b border-gray-200">
                <span className="text-gray-500">Current Bid</span>
                <span className="text-gray-900 font-semibold tabular-nums">₹{formatPrice(effectiveCurrentBid)}</span>
              </div>
              <div className="flex justify-between items-center bg-white p-2.5 rounded-lg border border-gray-200">
                <span className="text-gray-900 font-semibold">Your New Bid</span>
                <span className="text-lg font-bold text-red-600 tabular-nums">₹{formatPrice(parsedBidAmount)}</span>
              </div>
              <div className="flex justify-between items-center text-gray-500 pt-1">
                <span>Available Wallet Balance</span>
                <span className="font-semibold text-gray-900 tabular-nums">₹{availableWalletBalance.toLocaleString()}</span>
              </div>
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 mb-4">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberOneClickInModal}
                  onChange={(e) => setRememberOneClickInModal(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-600 cursor-pointer"
                />
                <div className="text-xs">
                  <span className="font-semibold text-gray-900 flex items-center gap-1">
                    <Zap className="w-3.5 h-3.5" /> Enable 1-Click Fast Bidding
                  </span>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    Bypass this confirmation popup for future bids.
                  </p>
                </div>
              </label>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowBidModal(false)}
                className="flex-1 py-2.5 px-4 rounded-lg border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50 transition text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBid}
                className="flex-1 py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold transition text-xs cursor-pointer"
              >
                Confirm & Place Bid
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Direct Sale Shift Modal */}
      {showDirectShiftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-lg p-6 max-w-md w-full shadow-lg border border-gray-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-gray-100 border border-gray-200 text-gray-700 flex items-center justify-center shrink-0">
                <Tag className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-gray-900">Shift to Direct Sale</h3>
                <p className="text-xs text-gray-500">Fixed-price 90-day listing</p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Fixed Asking Price (₹) *
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-gray-500 font-semibold text-sm">₹</span>
                <input
                  type="number"
                  value={newDirectPrice}
                  onChange={(e) => setNewDirectPrice(Math.max(0, parseInt(e.target.value) || 0))}
                  className="w-full pl-7 pr-3 py-2 bg-white border border-gray-300 rounded-lg font-bold text-sm text-gray-900 focus:border-red-600 outline-none tabular-nums"
                  placeholder="Enter fixed price"
                />
              </div>
              <p className="text-[11px] text-gray-500 mt-1">Previous starting bid: ₹{formatPrice(vehicle.startingPrice || vehicle.currentBid)}</p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowDirectShiftModal(false)}
                className="flex-1 py-2.5 rounded-lg border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50 text-xs transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!newDirectPrice || newDirectPrice <= 0) {
                    showToast('error', 'Please enter a valid fixed selling price.');
                    return;
                  }
                  setShowDirectShiftModal(false);
                  if (onConvertToDirectSale) {
                    onConvertToDirectSale(vehicle.id, newDirectPrice);
                  }
                }}
                className="flex-1 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-xs transition cursor-pointer"
              >
                Confirm & Shift
              </button>
            </div>
          </div>
        </div>
      )}

      {showVerificationModal && currentUser && (
        <IdentityVerificationModal
          currentUser={currentUser}
          isOpen={true}
          gateReason="bid"
          onClose={() => setShowVerificationModal(false)}
          onVerificationSubmitted={() => {
            setShowVerificationModal(false);
            showToast('success', 'Verification request submitted for review.');
          }}
        />
      )}

      {/* Fullscreen Lightbox */}
      {isLightboxOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/95 flex flex-col items-center justify-between p-4"
          onClick={() => setIsLightboxOpen(false)}
        >
          <div
            className="w-full max-w-6xl flex items-center justify-between text-white py-1"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5">
              <span className="font-semibold text-sm">
                {vehicle.year} {vehicle.make} {vehicle.model}
              </span>
              <span className="bg-white/15 px-2 py-0.5 rounded text-xs font-mono tabular-nums">
                {currentImageIndex + 1} / {galleryImages.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFitMode(fitMode === 'contain' ? 'cover' : 'contain')}
                className="bg-white/15 hover:bg-white/25 text-white text-xs font-medium px-3 py-1.5 rounded-lg cursor-pointer"
              >
                {fitMode === 'contain' ? 'Fit' : 'Fill'}
              </button>
              <button
                type="button"
                onClick={() => setIsLightboxOpen(false)}
                className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                aria-label="Close lightbox"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div
            className="relative flex-1 w-full max-w-6xl flex items-center justify-center my-auto overflow-hidden p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={mainImage}
              alt="Full Resolution View"
              className={`max-h-[82vh] max-w-[95vw] rounded-lg ${
                fitMode === 'contain' ? 'object-contain' : 'object-cover'
              }`}
            />

            {galleryImages.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={handlePrevImage}
                  className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center cursor-pointer"
                  aria-label="Previous image"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={handleNextImage}
                  className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center cursor-pointer"
                  aria-label="Next image"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </>
            )}
          </div>

          <div
            className="w-full max-w-4xl flex items-center justify-center gap-2 overflow-x-auto py-1"
            onClick={(e) => e.stopPropagation()}
          >
            {galleryImages.map((img, i) => (
              <img
                key={i}
                src={img}
                alt={`thumb-${i}`}
                onClick={() => setMainImage(img)}
                className={`h-12 w-16 object-cover rounded-lg border-2 cursor-pointer transition ${
                  mainImage === img ? 'border-red-600' : 'border-white/20 opacity-60 hover:opacity-100'
                }`}
              />
            ))}
          </div>
        </div>
      )}

      {/* RC Card Viewer Modal */}
      {showRcModal && canViewPrivateRc && (authorizedRcImageSrc || privateRcDetails?.hasRcImage || isLoadingRcImage) && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setShowRcModal(false)}
        >
          <div
            className="bg-white rounded-lg max-w-2xl w-full p-5 shadow-lg space-y-4 border border-gray-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-gray-200">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-gray-700" />
                <h3 className="font-bold text-gray-900 text-sm sm:text-base">
                  Vehicle Registration Certificate (RC)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRcModal(false)}
                className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 cursor-pointer"
                aria-label="Close RC modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-gray-50 p-3 rounded-lg border border-gray-200">
              <div>
                <span className="text-[11px] text-gray-500 block">Vehicle</span>
                <strong className="text-gray-900">{vehicle.year} {vehicle.make} {vehicle.model}</strong>
              </div>
              <div>
                <span className="text-[11px] text-gray-500 block">RC Status</span>
                <span className="text-green-700 font-semibold">Verified & Uploaded</span>
              </div>
              {authorizedVehicleNumber && (
                <div>
                  <span className="text-[11px] text-gray-500 block">Vehicle Number</span>
                  <span className="font-mono font-semibold text-gray-900">{authorizedVehicleNumber}</span>
                </div>
              )}
              {authorizedRcNumber && (
                <div>
                  <span className="text-[11px] text-gray-500 block">RC Number</span>
                  <span className="font-mono font-semibold text-gray-900">{authorizedRcNumber}</span>
                </div>
              )}
            </div>

            <div className="rounded-lg overflow-hidden border border-gray-200 bg-gray-950 flex items-center justify-center min-h-[200px] max-h-[60vh]">
              {authorizedRcImageSrc ? (
                <img
                  src={authorizedRcImageSrc}
                  alt="RC Card Document"
                  className="max-h-[58vh] w-auto max-w-full object-contain"
                />
              ) : (
                <div className="py-12 text-xs text-gray-300 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading protected RC document...</span>
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowRcModal(false)}
                className="bg-gray-900 hover:bg-black text-white text-xs font-semibold px-4 py-2 rounded-lg cursor-pointer"
              >
                Close Document
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Engagement Modal */}
      {engagementModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-lg max-w-md w-full overflow-hidden shadow-lg border border-gray-200 flex flex-col max-h-[85vh]">
            <div className="p-4 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div className="flex items-center gap-2">
                {engagementModal.type === 'views' && <Eye className="w-4 h-4 text-gray-700" />}
                {engagementModal.type === 'wishlist' && <Bookmark className="w-4 h-4 text-gray-700" />}
                {engagementModal.type === 'likes' && <Heart className="w-4 h-4 text-red-600" />}
                <h3 className="text-sm font-bold text-gray-900">
                  {engagementModal.type === 'views' && 'Viewers'}
                  {engagementModal.type === 'wishlist' && 'Saved to Wishlist'}
                  {engagementModal.type === 'likes' && 'Post Likes'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEngagementModal(null)}
                className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-600 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 divide-y divide-gray-100">
              {(() => {
                const list = engagementModal.type === 'views'
                  ? viewersList
                  : engagementModal.type === 'wishlist'
                  ? wishlistUsers
                  : likesList;

                if (!list || list.length === 0) {
                  return (
                    <div className="text-center py-8 px-4">
                      <p className="text-xs font-semibold text-gray-700">No entries recorded yet</p>
                      <p className="text-xs text-gray-500 mt-1">
                        Verified members interacting with this listing appear here.
                      </p>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    {list.map((u, i) => (
                      <div key={u.userId || i} className="flex items-center justify-between gap-3 py-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            src={u.avatarUrl || `https://i.pravatar.cc/150?u=${u.userId || i}`}
                            alt={u.username || 'User'}
                            className="w-9 h-9 rounded-full object-cover border border-gray-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-gray-900 truncate">
                              {u.fullName || u.username || 'Auksion Member'}
                            </div>
                            <div className="text-[11px] text-gray-500 truncate">
                              @{u.username || 'member'}
                            </div>
                          </div>
                        </div>
                        <span className="text-[11px] text-gray-500 shrink-0">
                          {(() => {
                            if (!u.timestamp) return 'Recorded';
                            const diff = getServerNow() - u.timestamp;
                            if (diff < 60000) return 'Just now';
                            if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
                            if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
                            return new Date(u.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                          })()}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            <div className="p-3 border-t border-gray-200 bg-gray-50 flex justify-end">
              <button
                type="button"
                onClick={() => setEngagementModal(null)}
                className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bid History Modal */}
      {showBidHistoryModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          onClick={() => setShowBidHistoryModal(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="bid-history-modal-title"
        >
          <div
            className="bg-white rounded-lg max-w-md w-full overflow-hidden shadow-lg border border-gray-200 flex flex-col max-h-[85vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-gray-200 flex items-center justify-between gap-3 bg-gray-50">
              <div className="flex items-center gap-2.5 min-w-0">
                <History className="w-4 h-4 text-gray-700 shrink-0" />
                <div className="min-w-0">
                  <h3 id="bid-history-modal-title" className="text-sm font-bold text-gray-900 truncate">
                    {t.bidHistory || 'Bid History'}
                  </h3>
                  <p className="text-[11px] text-gray-500 truncate tabular-nums">
                    {vehicle.year} {vehicle.make} {vehicle.model} · {bidHistory.length}{' '}
                    {bidHistory.length === 1 ? 'bid event' : 'bid events'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBidHistoryModal(false)}
                className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-600 cursor-pointer shrink-0"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {bidHistory.length > 1 && (
              <div className="px-4 py-2 border-b border-gray-200 bg-white flex items-center justify-between gap-2 text-[11px]">
                <span className="text-gray-500 font-medium">
                  {bidHistorySort === 'chronological' ? 'Chronological (earliest first)' : 'Newest first'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setBidHistorySort((prev) => (prev === 'chronological' ? 'newest' : 'chronological'))
                  }
                  className="inline-flex items-center gap-1 font-semibold text-gray-700 hover:text-gray-900 px-2 py-1 rounded hover:bg-gray-100 transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowUpDown className="w-3 h-3" />
                  <span>{bidHistorySort === 'chronological' ? 'Show newest' : 'Show chronological'}</span>
                </button>
              </div>
            )}

            <div className="p-4 overflow-y-auto flex-1">
              {isLoadingBidHistory ? (
                <div className="space-y-3 py-2">
                  {[0, 1, 2].map((skeletonIdx) => (
                    <div
                      key={skeletonIdx}
                      className="flex items-center justify-between gap-3 py-2 animate-pulse"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-full bg-gray-200 shrink-0" />
                        <div className="space-y-1.5">
                          <div className="h-3 w-28 bg-gray-200 rounded" />
                          <div className="h-2.5 w-20 bg-gray-100 rounded" />
                        </div>
                      </div>
                      <div className="h-4 w-20 bg-gray-200 rounded" />
                    </div>
                  ))}
                </div>
              ) : bidHistoryError ? (
                <div className="text-center py-8 px-4 space-y-2">
                  <Lock className="w-6 h-6 text-gray-400 mx-auto" />
                  <p className="text-xs font-semibold text-gray-800">{bidHistoryError}</p>
                </div>
              ) : bidHistory.length === 0 ? (
                <div className="text-center py-8 px-4 space-y-1.5">
                  <Gavel className="w-6 h-6 text-gray-400 mx-auto" />
                  <p className="text-xs font-semibold text-gray-800">No bid events recorded yet</p>
                  <p className="text-xs text-gray-500">
                    {isUpcoming
                      ? 'Chronological bids will appear here once live bidding begins.'
                      : 'Be the first member to place a bid on this vehicle.'}
                  </p>
                  {isUpcoming && upcomingBids.length > 0 && (
                    <p className="text-[11px] text-gray-500 pt-1 tabular-nums">
                      {upcomingBids.length} pre-bid {upcomingBids.length === 1 ? 'participant' : 'participants'} registered at ₹{formatPrice(askingPrice)}
                    </p>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-gray-100">
                  {(() => {
                    const indexedBids = bidHistory.map((bid, idx) => ({
                      bid,
                      chronologicalIndex: idx,
                      increment:
                        idx > 0
                          ? Math.max(0, Number(bid.amount || 0) - Number(bidHistory[idx - 1].amount || 0))
                          : 0
                    }));
                    const displayedBids =
                      bidHistorySort === 'newest' ? [...indexedBids].reverse() : indexedBids;

                    return displayedBids.map(({ bid, chronologicalIndex, increment }, renderIdx) => {
                      const bidderUid = bid.userId || bid.bidderId;
                      const rawUsername = bid.username || bid.bidderUsername || 'member';
                      const matchedUser = allUsers?.find(
                        (u) =>
                          (bidderUid && u.id === bidderUid) ||
                          (u.username && u.username.toLowerCase() === rawUsername.toLowerCase())
                      );
                      const displayUsername = matchedUser?.username || rawUsername;
                      const isCurrentUser = Boolean(
                        currentUser?.id && bidderUid && currentUser.id === bidderUid
                      );
                      const isHighestBid = chronologicalIndex === bidHistory.length - 1;
                      const isOpeningFromPreBid = bid.type === 'first_bidder_from_upcoming';
                      const formattedTime = bid.timestamp
                        ? new Date(bid.timestamp).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit'
                          })
                        : 'Recorded';

                      const rowContent = (
                        <>
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="font-mono text-[11px] text-gray-400 w-6 shrink-0 tabular-nums text-start">
                              #{chronologicalIndex + 1}
                            </span>
                            <img
                              src={
                                matchedUser?.avatarUrl ||
                                `https://i.pravatar.cc/150?u=${bidderUid || rawUsername}`
                              }
                              alt={`@${displayUsername}`}
                              referrerPolicy="no-referrer"
                              className="w-8 h-8 rounded-full object-cover border border-gray-200 shrink-0"
                            />
                            <div className="min-w-0 text-start">
                              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                <span className="font-semibold text-gray-900 truncate">
                                  @{displayUsername}
                                </span>
                                {isCurrentUser && (
                                  <span className="text-[11px] font-semibold text-gray-600">
                                    · You
                                  </span>
                                )}
                                {isHighestBid && (
                                  <span className="text-[11px] font-semibold text-emerald-700">
                                    · {isEnded && vehicle.status === 'Sold' ? 'Winning' : 'Leading'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-gray-500 truncate tabular-nums">
                                <span>{formattedTime}</span>
                                {isOpeningFromPreBid && (
                                  <>
                                    <span aria-hidden="true"> · </span>
                                    <span>Opening priority</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="text-end shrink-0">
                            <div className="text-xs sm:text-sm font-bold text-gray-900 tabular-nums">
                              ₹{formatPrice(bid.amount)}
                            </div>
                            {increment > 0 && (
                              <div className="text-[11px] text-gray-500 tabular-nums">
                                +₹{formatPrice(increment)}
                              </div>
                            )}
                          </div>
                        </>
                      );

                      if (onViewProfile && matchedUser) {
                        return (
                          <button
                            key={bid.id || `${bidderUid || rawUsername}-${bid.timestamp}-${renderIdx}`}
                            type="button"
                            onClick={() => {
                              setShowBidHistoryModal(false);
                              onViewProfile(matchedUser);
                            }}
                            className="w-full flex items-center justify-between gap-3 py-2.5 px-1 rounded-md hover:bg-gray-50 transition cursor-pointer"
                          >
                            {rowContent}
                          </button>
                        );
                      }

                      return (
                        <div
                          key={bid.id || `${bidderUid || rawUsername}-${bid.timestamp}-${renderIdx}`}
                          className="flex items-center justify-between gap-3 py-2.5 px-1"
                        >
                          {rowContent}
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>

            <div className="p-3 border-t border-gray-200 bg-gray-50 flex items-center justify-between gap-3">
              <span className="text-xs text-gray-600 font-medium tabular-nums truncate">
                {bidHistory.length > 0
                  ? `Latest: ₹${formatPrice(bidHistory[bidHistory.length - 1].amount)}`
                  : 'No bids placed yet'}
              </span>
              <button
                type="button"
                onClick={() => setShowBidHistoryModal(false)}
                className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};