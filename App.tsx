import { DashboardView } from './components/ManageDashboard';
import React, { useState, useEffect, useRef } from 'react';
import { Navbar } from './components/Navbar';
import { VehicleCard } from './components/VehicleCard';
import { VehicleDetail } from './components/VehicleDetail';
import { BottomNav } from './components/BottomNav';
import { Auth } from './components/Auth';
import { SellCar } from './components/SellCar';
import { Settings } from './components/Settings';
import { SearchUsers } from './components/SearchUsers';
import { AdminPanel } from './components/AdminPanel';
import { HelpSupport } from './components/HelpSupport';
import { WalletView } from './components/WalletView';
import { IdentityVerificationModal } from './components/IdentityVerificationModal';
import { VehicleCardSkeleton, VehicleDetailSkeleton, DashboardSkeleton } from './components/Skeletons';
import { HomeInfoPages, InfoSectionType } from './components/HomeInfoPages';
import { DirectChatView } from './components/DirectChatView';
import { StockManagement } from './components/StockManagement';
import { CookieConsentBanner } from './components/CookieConsentBanner';
import { HomeBannerCarousel } from './components/HomeBannerCarousel';
import { AiSupportDrawer } from './components/AiSupportDrawer';
import { OnboardingWizard } from './components/OnboardingWizard';
import { ParticipatedView } from './components/ParticipatedView';
import { NotificationCenterView } from './components/NotificationCenterView';
import {
  DealAssuranceBanner,
  DealAssuranceFeePopup,
  DealWorkspaceModal,
  isDealProtected,
} from './components/DealAssuranceModalBanner';
import { generateStockNumber, buildStockRecord, saveStockRecordToFirestore } from './utils/stockHelper';
import { prepareVehicleForFirestore, prepareVehicleListingPayloads, compressImage } from './utils/imageCompression';
import { uploadDataUrlToStorage } from './utils/storageUpload';
import { saveActiveSession, getActiveSession } from './utils/cookieManager';
import { Vehicle, User, VehicleStatus, Deal, AppNotification } from './types';
import { TRANSLATIONS } from './constants';
import { auth, db, OperationType, buildFirestoreErrorInfo } from './firebase';
import { onAuthStateChanged, signOut, User as FirebaseUser } from 'firebase/auth';
import { collection, onSnapshot, query, where, orderBy, limit, doc, updateDoc, setDoc, getDocs, getDoc, arrayUnion, arrayRemove, increment, addDoc, runTransaction } from 'firebase/firestore';
import { buildValidUsernameBase, validateInstagramUsername } from './utils/username';
import { authFetch } from './utils/apiClient';
import { startServerClockSync, getServerNow } from './utils/serverClock';
import {
  subscribeUserCache,
  getAllCachedUsers,
  primeUserCache,
  fetchUserById,
  fetchUsersByIds,
  fetchUsersSamplePage,
  searchUsersByPrefix,
  getCachedUserByUsername,
  fetchUserByUsername,
} from './utils/userCache';
import { clearAllAdminCaches } from './utils/adminPagination';
import {
  ThemeMode,
  applyTextSizePx,
  applyTheme,
  getOrCreateDeviceId,
  getSavedLanguage,
  getSavedTextSizePx,
  getSavedTheme,
  saveLanguagePreference,
  saveOrUpdateSavedAccount,
} from './utils/accountManager';
import { playBidClickSound, playUserBidPlacedSound, playMultiUserRapidClick } from './utils/soundEffects';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Ban,
  Bell,
  Building2,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Coins,
  Cookie,
  Eye,
  FileText,
  Flag,
  Gavel,
  Globe,
  Headphones,
  Heart,
  HelpCircle,
  Image as ImageIcon,
  IndianRupee,
  LayoutGrid,
  Lightbulb,
  Link2,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Pencil,
  Plus,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Settings as SettingsIcon,
  Tag,
  Trash2,
  Trophy,
  Users,
  X,
  Zap,
  Bookmark,
  BarChart3,
} from 'lucide-react';

type ViewState = 'home' | 'detail' | 'profile' | 'auth' | 'sell' | 'stock' | 'settings' | 'search' | 'admin' | 'deleted' | 'support' | 'wallet' | 'terms' | 'privacy' | 'help' | 'faq' | 'contact' | 'help_center' | 'chat' | 'notifications';
type AuctionFilter = 'all' | 'live' | 'upcoming' | 'for_sale';
type ProfileTab = 'auctions' | 'watchlist' | 'won' | 'lost' | 'dashboard' | 'participated';

export const App: React.FC = () => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [pendingVerificationUser, setPendingVerificationUser] = useState<FirebaseUser | null>(null);
  const [authSyncTick, setAuthSyncTick] = useState(0);
  const [deviceSessionReadyUid, setDeviceSessionReadyUid] = useState<string | null>(null);
  const [profileSetupError, setProfileSetupError] = useState<string | null>(null);
  const [profileSetupSlow, setProfileSetupSlow] = useState(false);
  const [currentView, setCurrentView] = useState<ViewState>('home');
  const [activeInfoSection, setActiveInfoSection] = useState<InfoSectionType>('help_center');
  const [settingsSection, setSettingsSection] = useState<any>(undefined);
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  
  // User State
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [currentLanguage, setCurrentLanguage] = useState<string>(() => getSavedLanguage());
  const [textSizePx, setTextSizePx] = useState<number>(() => getSavedTextSizePx());
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getSavedTheme());
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  const [isAiSupportOpen, setIsAiSupportOpen] = useState(false);

  // Chat State
  const [chatTargetUser, setChatTargetUser] = useState<User | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);

  // Profile State
  const [profileUser, setProfileUser] = useState<User | null>(null); // User currently being viewed
  const [profileTab, setProfileTab] = useState<ProfileTab>('auctions');
  const [profileListedFilter, setProfileListedFilter] = useState<'all' | 'auction' | 'direct'>('all');
  const [profileAccountInfo, setProfileAccountInfo] = useState<{
    createdAt?: number | null;
    createdState?: string | null;
    createdCountry?: string | null;
    createdDistrict?: string | null;
  } | null>(null);
  const [isBlockLoading, setIsBlockLoading] = useState(false);
  const [showOtherUserSettingsModal, setShowOtherUserSettingsModal] = useState(false);
  const [transferAmountInput, setTransferAmountInput] = useState('');
  const [transferNoteInput, setTransferNoteInput] = useState('');
  const [isTransferringFunds, setIsTransferringFunds] = useState(false);
  const [transferFeedback, setTransferFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [reportReason, setReportReason] = useState('Scam or Fraudulent Activity');
  const [reportDetails, setReportDetails] = useState('');
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [reportFeedback, setReportFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  
  const [auctionFilter, setAuctionFilter] = useState<AuctionFilter>('all');
  const [isLoading, setIsLoading] = useState(true);

  // User Bidding History State (for Won & Lost profile tracking, loaded lazily per profile)
  const [userProfileBids, setUserProfileBids] = useState<any[]>([]);
  const [profileVehiclesExtra, setProfileVehiclesExtra] = useState<Vehicle[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>(() => getAllCachedUsers());
  const prevVehicleBidsMapRef = useRef<Map<string, number>>(new Map());
  const initialVehiclesLoadedRef = useRef<boolean>(false);
  const lastVehiclesRefreshAtRef = useRef<number>(0);
  const vehiclesQueryModeRef = useRef<'listedAt' | 'endTime' | 'plain'>('listedAt');
  const [liveWindowTick, setLiveWindowTick] = useState(0);
  const [showArchiveModal, setShowArchiveModal] = useState(false);
  const [archiveFilter, setArchiveFilter] = useState<'all' | 'listings' | 'bids'>('all');
  const [showFollowModal, setShowFollowModal] = useState<'followers' | 'following' | null>(null);
  const [showDiscoverDrawer, setShowDiscoverDrawer] = useState(false);
  const [discoverSearch, setDiscoverSearch] = useState('');
  const [isFollowLoading, setIsFollowLoading] = useState(false);
  const [isUpdatingAvatar, setIsUpdatingAvatar] = useState(false);
  const [isUpdatingBanner, setIsUpdatingBanner] = useState(false);
  const profileAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const profileBannerInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    applyTextSizePx(textSizePx);
  }, [textSizePx]);

  useEffect(() => {
    applyTheme(themeMode);
  }, [themeMode]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dir = ['Arabic', 'Urdu'].includes(currentLanguage) ? 'rtl' : 'ltr';
    }
  }, [currentLanguage]);

  const handleLanguageChange = (lang: string) => {
    setCurrentLanguage(lang);
    saveLanguagePreference(lang);
    if (currentUser?.id) {
      setDoc(doc(db, 'users', currentUser.id), { preferredLanguage: lang }, { merge: true }).catch(() => {});
    }
  };

  const handleThemeChange = (mode: ThemeMode) => {
    const applied = applyTheme(mode);
    setThemeMode(applied);
    if (currentUser?.id) {
      setDoc(doc(db, 'users', currentUser.id), { preferredTheme: applied }, { merge: true }).catch(() => {});
    }
  };

  const handleTextSizeChange = (px: number) => {
    const applied = applyTextSizePx(px);
    setTextSizePx(applied);
    if (currentUser?.id) {
      setDoc(doc(db, 'users', currentUser.id), { textSizePx: applied }, { merge: true }).catch(() => {});
    }
  };

  // 100% Live Server-backed User Bids (replaces localStorage & cookies completely)
  const [userBidVehicleIds, setUserBidVehicleIds] = useState<string[]>([]);

  // Firestore Quota Guard
  const [isQuotaExhausted, setIsQuotaExhausted] = useState<boolean>(false);

  // Non-blocking max-3 toast queue & account appeal state
  type ToastType = 'success' | 'error' | 'info' | 'warning';
  const [toastQueue, setToastQueue] = useState<Array<{ id: string; message: string; type: ToastType }>>([]);
  const toastQueueRef = useRef<Array<{ id: string; message: string; type: ToastType }>>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const toastDedupRef = useRef<Map<string, number>>(new Map());
  const recentLocalToastRef = useRef<Map<string, number>>(new Map());
  const [appealReason, setAppealReason] = useState('');
  const [isSubmittingAppeal, setIsSubmittingAppeal] = useState(false);

  const dismissToast = (id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    const next = toastQueueRef.current.filter((t) => t.id !== id);
    toastQueueRef.current = next;
    setToastQueue(next);
  };

  const enqueueToastPopup = (message: string, type: ToastType = 'success') => {
    const clean = String(message || '').trim();
    if (!clean) return;
    const current = toastQueueRef.current;
    // Max 3 toasts visible at once; extra notifications still go to Notification Center
    if (current.length >= 3) return;
    if (current.some((t) => t.message === clean && t.type === type)) return;

    const id = `tst_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const next = [...current, { id, message: clean, type }];
    toastQueueRef.current = next;
    setToastQueue(next);

    const durationMs = type === 'error' || type === 'warning' ? 3000 : 500;
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(id);
      const remaining = toastQueueRef.current.filter((t) => t.id !== id);
      toastQueueRef.current = remaining;
      setToastQueue(remaining);
    }, durationMs);
    toastTimersRef.current.set(id, timer);
  };

  const showToast = (
    message: string,
    type: ToastType = 'success',
    options?: {
      skipPersist?: boolean;
      title?: string;
      link?: string;
      vehicleId?: string;
      vehicleTitle?: string;
      vehicleImage?: string;
    }
  ) => {
    const clean = String(message || '').trim();
    if (!clean) return;
    enqueueToastPopup(clean, type);

    if (!options?.skipPersist && auth.currentUser?.uid) {
      const dedupKey = `${type}:${clean}`;
      const now = Date.now();
      const lastSentAt = toastDedupRef.current.get(dedupKey) || 0;
      if (now - lastSentAt >= 2500) {
        toastDedupRef.current.set(dedupKey, now);
        recentLocalToastRef.current.set(clean, now);
        authFetch('/api/notifications/toast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: clean,
            type,
            title: options?.title,
            link: options?.link,
            vehicleId: options?.vehicleId,
            vehicleTitle: options?.vehicleTitle,
            vehicleImage: options?.vehicleImage,
          }),
        })
          .then(async (r) => {
            const d = await r.json().catch(() => null);
            if (d?.id) seenIncomingNotifIdsRef.current.add(String(d.id));
          })
          .catch(() => {});
      }
    }
  };

  useEffect(() => {
    return () => {
      toastTimersRef.current.forEach((timer) => clearTimeout(timer));
      toastTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!currentUser?.id || userProfileBids.length === 0) return;
    const ids = Array.from(
      new Set(
        userProfileBids
          .filter(b => b.userId === currentUser.id || b.bidderId === currentUser.id)
          .map(b => String(b.vehicleId))
          .filter(Boolean)
      )
    );
    setUserBidVehicleIds(prev => Array.from(new Set([...prev, ...ids])));
  }, [currentUser?.id, userProfileBids]);

  // Translations
  const t = TRANSLATIONS[currentLanguage] || TRANSLATIONS['English (US)'];

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const notifInitializedRef = useRef<boolean>(false);
  const seenIncomingNotifIdsRef = useRef<Set<string>>(new Set());

  const applyNotificationsSnapshotList = (rawItems: any[], uid: string) => {
    const normalized: AppNotification[] = rawItems.map((data: any) => ({
      ...data,
      id: String(data.id),
      userId: String(data.userId || uid),
      type: String(data.type || 'info'),
      title: String(data.title || 'Update'),
      message: String(data.message || ''),
      createdAt: Number(data.createdAt || data.timestamp || Date.now()),
      read: Boolean(data.read),
      seen: Boolean(data.seen ?? data.read),
    }));
    setNotifications(normalized);

    if (!notifInitializedRef.current) {
      for (const n of normalized) seenIncomingNotifIdsRef.current.add(n.id);
      notifInitializedRef.current = true;
      return;
    }

    for (const n of normalized) {
      if (seenIncomingNotifIdsRef.current.has(n.id)) continue;
      seenIncomingNotifIdsRef.current.add(n.id);
      if (n.read || n.seen) continue;
      const recentAt = recentLocalToastRef.current.get(n.message);
      if (recentAt && Date.now() - recentAt < 5000) continue;
      const sev: ToastType =
        n.severity === 'error'
          ? 'error'
          : n.severity === 'warning'
          ? 'warning'
          : n.severity === 'success'
          ? 'success'
          : 'info';
      enqueueToastPopup(n.message || n.title, sev);
    }
  };

  const refreshNotifications = async (uid?: string) => {
    const targetUid = uid || auth.currentUser?.uid;
    if (!targetUid) return;
    try {
      const res = await authFetch('/api/notifications/my?limit=30');
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && Array.isArray(data.items)) {
        applyNotificationsSnapshotList(data.items, targetUid);
      }
    } catch {
      // Non-blocking
    }
  };

  useEffect(() => {
    if (currentView === 'notifications' && currentUser?.id) {
      void refreshNotifications(currentUser.id);
    }
  }, [currentView, currentUser?.id]);
  const [userDeals, setUserDeals] = useState<Deal[]>([]);
  const [activeWorkspaceDeal, setActiveWorkspaceDeal] = useState<Deal | null>(null);
  const [feePopupDeal, setFeePopupDeal] = useState<Deal | null>(null);
  const [payingDealId, setPayingDealId] = useState<string | null>(null);

  const refreshUserDeals = async () => {
    if (!auth.currentUser?.uid) return;
    try {
      const res = await authFetch('/api/deals/my');
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.deals)) {
        setUserDeals(data.deals);
      }
    } catch {
      // Non-blocking
    }
  };

  useEffect(() => {
    if (!currentUser?.id) {
      setUserDeals([]);
      setActiveWorkspaceDeal(null);
      setFeePopupDeal(null);
      return;
    }
    void refreshUserDeals();
  }, [currentUser?.id]);

  useEffect(() => {
    if (!currentUser?.id || userDeals.length === 0) return;
    const unpaidDeal = userDeals.find((d) => {
      if (d.vehicleExists === false) return false;
      if (!['awaiting_fees', 'active'].includes(d.status)) return false;
      const isBuyer = d.buyerId === currentUser.id;
      const isSeller = d.sellerId === currentUser.id;
      if (!isBuyer && !isSeller) return false;
      if (isDealProtected(d)) return false;
      try {
        const seenKey = `autobid_deal_popup_seen_${currentUser.id}_${d.id}`;
        return localStorage.getItem(seenKey) !== '1';
      } catch {
        return false;
      }
    });
    if (unpaidDeal) {
      try {
        localStorage.setItem(`autobid_deal_popup_seen_${currentUser.id}_${unpaidDeal.id}`, '1');
      } catch {}
      setFeePopupDeal(unpaidDeal);
    }
  }, [currentUser?.id, userDeals]);

  const handleDealUpdated = (updated: Deal) => {
    setUserDeals((prev) => {
      const exists = prev.some((d) => d.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((d) => (d.id === updated.id ? updated : d));
    });
    setActiveWorkspaceDeal((prev) => (prev && prev.id === updated.id ? updated : prev));
    setFeePopupDeal((prev) => (prev && prev.id === updated.id ? null : prev));
    if (updated.vehicleId && (updated.status === 'cancelled_mutual' || updated.status === 'under_review')) {
      const patch: Partial<Vehicle> =
        updated.status === 'cancelled_mutual'
          ? ({
              isCompromised: true,
              dealStatus: 'cancelled_mutual',
              compromisedAt: updated.resolvedAt || Date.now(),
              status: 'Ended' as VehicleStatus,
              isConcluded: true,
              winningUserId: undefined,
              winningUsername: undefined,
              winningBidderId: undefined,
              userBidStatus: undefined,
              finalSoldPrice: undefined,
            } as Partial<Vehicle>)
          : { dealStatus: updated.status };
      setSelectedVehicle((prev) => (prev && prev.id === updated.vehicleId ? { ...prev, ...patch } : prev));
      setVehicles((prev) => prev.map((v) => (v.id === updated.vehicleId ? { ...v, ...patch } : v)));
      setProfileVehiclesExtra((prev) => prev.map((v) => (v.id === updated.vehicleId ? { ...v, ...patch } : v)));
    }
  };

  const handlePayDealFee = async (deal: Deal) => {
    if (!currentUser) return;
    setPayingDealId(deal.id);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(deal.vehicleId)}/pay-fee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (res.status === 400 && data?.code === 'INSUFFICIENT_FUNDS') {
        showToast(data?.error || 'Insufficient wallet balance. Please add money to your wallet.', 'error', { skipPersist: true });
        setFeePopupDeal(null);
        navigate('wallet');
        return;
      }
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to pay Deal Assurance fee.');
      }
      if (typeof data.newBalance === 'number') {
        setCurrentUser((prev) => (prev ? { ...prev, deposits: data.newBalance } : prev));
      }
      if (data.deal) {
        handleDealUpdated(data.deal);
      }
      showToast(
        data.protectedByOtherParty
          ? 'This deal is already protected by the other party.'
          : 'Deal Assurance fee paid. Protected Mode is now active.',
        'success',
        { skipPersist: true }
      );
    } catch (err: any) {
      showToast(err?.message || 'Could not pay Deal Assurance fee.', 'error', { skipPersist: true });
    } finally {
      setPayingDealId(null);
    }
  };

  const handleOpenDealById = async (dealId: string) => {
    const existing = userDeals.find((d) => d.id === dealId || d.vehicleId === dealId);
    if (existing) {
      setActiveWorkspaceDeal(existing);
      return;
    }
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(dealId)}`);
      const data = await res.json();
      if (res.ok && data?.success && data.deal) {
        handleDealUpdated(data.deal);
        setActiveWorkspaceDeal(data.deal);
      } else {
        showToast(data?.error || 'Could not open Deal Assurance workspace.', 'error', { skipPersist: true });
      }
    } catch {
      showToast('Could not open Deal Assurance workspace.', 'error', { skipPersist: true });
    }
  };

  // Dynamically synchronize vehicle ownership whenever currentUser changes
  useEffect(() => {
    if (!currentUser?.id) return;
    setVehicles(prev => prev.map(v => ({
      ...v,
      isOwner: Boolean(currentUser.id && v.ownerId === currentUser.id)
    })));
  }, [currentUser?.id]);

  const isVerifiedAuthUser = async (fbUser: FirebaseUser | null): Promise<boolean> => {
    return Boolean(fbUser?.emailVerified);
  };

  const syncedBootstrapAdminUidRef = useRef<string | null>(null);
  const syncedOriginUidRef = useRef<string | null>(null);
  const syncedDeviceUidRef = useRef<string | null>(null);
  const syncedLanguageUidRef = useRef<string | null>(null);
  const syncedThemeUidRef = useRef<string | null>(null);
  const syncedTextSizeUidRef = useRef<string | null>(null);

  // Listen to Auth State + Dual Public/Private User Docs (A1)
  useEffect(() => {
    let unsubUserDoc: (() => void) | null = null;
    let unsubUserPrivateDoc: (() => void) | null = null;
    let unsubNotifs: (() => void) | null = null;
    let authEventSeq = 0;

    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      const currentSeq = ++authEventSeq;
      if (unsubUserDoc) {
        unsubUserDoc();
        unsubUserDoc = null;
      }
      if (unsubUserPrivateDoc) {
        unsubUserPrivateDoc();
        unsubUserPrivateDoc = null;
      }
      if (unsubNotifs) {
        unsubNotifs();
        unsubNotifs = null;
      }

      if (user) {
        void (async () => {
          const verified = await isVerifiedAuthUser(user);
          if (currentSeq !== authEventSeq) return;

          if (!verified) {
            setPendingVerificationUser(user);
            setIsAuthenticated(false);
            setProfileSetupError(null);
            setCurrentUser(null);
            setProfileUser(null);
            setNotifications([]);
            notifInitializedRef.current = false;
            seenIncomingNotifIdsRef.current.clear();
            return;
          }

          setPendingVerificationUser(null);
          setProfileSetupError(null);
          setIsAuthenticated(true);
        const userDocRef = doc(db, 'users', user.uid);
        const userPrivateRef = doc(db, 'user_private', user.uid);
        let latestPublicUser: Record<string, any> | null = null;
        let latestPrivateUser: Record<string, any> = {};
        let createdPrivateDoc = false;
        let isBootstrappingProfile = false;

        const isBootstrapAdmin = Boolean(
          verified && (user.email || '').toLowerCase().trim() === 'mmwajnnd@gmail.com'
        );

        const syncMergedUser = () => {
          if (!latestPublicUser) return;
          const fbCreatedMs = user.metadata?.creationTime ? Date.parse(user.metadata.creationTime) : 0;
          const {
            role: _privRole,
            isVerified: _privIsVerified,
            verificationStatus: _privVerificationStatus,
            hasStockInsightsAccess: _privHasStockInsightsAccess,
            stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
            ...safePrivateUser
          } = latestPrivateUser || {};
          const userData = {
            ...latestPublicUser,
            ...safePrivateUser,
            id: user.uid,
            createdAt: latestPublicUser.createdAt || (Number.isFinite(fbCreatedMs) && fbCreatedMs > 0 ? fbCreatedMs : Date.now())
          } as User;

          if (isBootstrapAdmin && userData.role !== 'admin') {
            userData.role = 'admin';
            if (syncedBootstrapAdminUidRef.current !== user.uid) {
              syncedBootstrapAdminUidRef.current = user.uid;
              authFetch('/api/auth/sync-bootstrap-admin', { method: 'POST' })
                .then(async (res) => {
                  if (res.ok) {
                    await user.getIdToken(true).catch(() => {});
                  }
                })
                .catch(() => {});
            }
          }

          // Immediate Session Revocation Check (Force-termination by administrator)
          if (userData.isRevoked || (userData.sessionRevokedAt && (!userData.loginTime || userData.sessionRevokedAt > userData.loginTime))) {
            console.warn("[Security] Active session has been force-terminated by administrator.");
            signOut(auth).catch(() => {});
            setCurrentUser(null);
            setIsAuthenticated(false);
            setCurrentView('home');
            showToast("Security Alert: Your active session has been terminated by the platform administrator. You have been signed out.", "error", { skipPersist: true });
            return;
          }

          const sanitizedSelfUser: User = {
            ...userData,
            createdState: undefined,
            createdCountry: undefined,
            createdDistrict: undefined
          };
          setCurrentUser(sanitizedSelfUser);
          primeUserCache(sanitizedSelfUser);
          setProfileUser(prev => (!prev || prev.id === sanitizedSelfUser.id) ? sanitizedSelfUser : prev);

          // Apply saved Firestore language once per session/user switch
          if (syncedLanguageUidRef.current !== user.uid) {
            syncedLanguageUidRef.current = user.uid;
            if (userData.preferredLanguage && TRANSLATIONS[userData.preferredLanguage]) {
              setCurrentLanguage(userData.preferredLanguage);
              saveLanguagePreference(userData.preferredLanguage);
            }
          }

          // Apply saved Firestore theme once per session/user switch
          if (syncedThemeUidRef.current !== user.uid) {
            syncedThemeUidRef.current = user.uid;
            if (userData.preferredTheme === 'dark' || userData.preferredTheme === 'light') {
              const applied = applyTheme(userData.preferredTheme);
              setThemeMode(applied);
            }
          }

          // Apply saved Firestore text size once per session/user switch
          if (syncedTextSizeUidRef.current !== user.uid) {
            syncedTextSizeUidRef.current = user.uid;
            if (typeof userData.textSizePx === 'number' && Number.isFinite(userData.textSizePx)) {
              const appliedPx = applyTextSizePx(userData.textSizePx);
              setTextSizePx(appliedPx);
            }
          }

          // Keep local account switcher entry up-to-date
          saveOrUpdateSavedAccount({
            uid: user.uid,
            email: userData.email || user.email || '',
            username: userData.username || 'user',
            fullName: userData.fullName || userData.username || 'User',
            avatarUrl: userData.avatarUrl || user.photoURL || `https://i.pravatar.cc/150?u=${user.uid}`,
            role: userData.role,
            providerId: user.providerData?.[0]?.providerId || 'password',
            lastUsedAt: Date.now()
          });

          // Sync account creation origin metadata (createdAt, createdState, createdCountry) once per user
          if (syncedOriginUidRef.current !== user.uid) {
            syncedOriginUidRef.current = user.uid;
            authFetch('/api/auth/account-origin', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                createdAt: userData.createdAt,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
              })
            })
              .then((res) => res.json())
              .then((origin) => {
                if (!origin?.success) return;
                if (origin.createdAt) {
                  setCurrentUser(prev => prev && prev.id === user.uid ? { ...prev, createdAt: origin.createdAt } : prev);
                  setProfileUser(prev => prev && prev.id === user.uid ? { ...prev, createdAt: origin.createdAt } : prev);
                }
              })
              .catch(() => {});
          }

          // Register this device as an active logged-in device once per session
          if (syncedDeviceUidRef.current !== user.uid) {
            syncedDeviceUidRef.current = user.uid;
            setDeviceSessionReadyUid(null);
            authFetch('/api/sessions/device-login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                deviceId: getOrCreateDeviceId(),
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
              })
            })
              .catch(() => {})
              .finally(() => {
                if (currentSeq === authEventSeq) {
                  setDeviceSessionReadyUid(user.uid);
                }
              });
          } else {
            setDeviceSessionReadyUid(prev => (prev === user.uid ? prev : user.uid));
          }

          if (userData.suspensionStatus === 'temporary' || userData.suspensionStatus === 'permanent' || userData.isDeleted) {
            setCurrentView('deleted');
          } else {
            setCurrentView(prev => (prev === 'deleted' ? 'home' : prev));
          }
        };

        unsubUserPrivateDoc = onSnapshot(userPrivateRef, (privSnap) => {
          if (privSnap.exists()) {
            createdPrivateDoc = true;
            latestPrivateUser = privSnap.data() || {};
          } else {
            latestPrivateUser = {};
          }
          syncMergedUser();
        }, (err) => {
          console.warn('User private fetch notice:', err);
        });

        unsubUserDoc = onSnapshot(userDocRef, (docSnap) => {
          if (docSnap.exists()) {
            setProfileSetupError(null);
            latestPublicUser = docSnap.data() as Record<string, any>;
            syncMergedUser();
          } else if (!isBootstrappingProfile) {
            isBootstrappingProfile = true;
            setProfileSetupError(null);
            let pendingStoredUsername: string | null = null;
            try {
              pendingStoredUsername = sessionStorage.getItem(`autobid_pending_username_${user.uid}`);
              if (pendingStoredUsername) {
                sessionStorage.removeItem(`autobid_pending_username_${user.uid}`);
              }
            } catch {
              pendingStoredUsername = null;
            }

            const rawPreferred = pendingStoredUsername || user.displayName || user.email?.split('@')[0] || `user_${user.uid.slice(0, 6)}`;
            const baseUsername = buildValidUsernameBase(rawPreferred);
            const fallbackFullName = user.displayName || pendingStoredUsername || user.email?.split('@')[0] || 'User';
            const fallbackAvatar = user.photoURL || `https://i.pravatar.cc/150?u=${user.uid}`;

            const isCandidateAvailable = async (cand: string): Promise<boolean> => {
              if (!validateInstagramUsername(cand).isValid) return false;
              const lockSnap = await getDoc(doc(db, 'usernames', cand)).catch(() => null);
              if (lockSnap?.exists() && lockSnap.data()?.uid !== user.uid) return false;
              const existingUserSnap = await getDocs(
                query(collection(db, 'users'), where('username', '==', cand), limit(1))
              ).catch(() => null);
              if (existingUserSnap && !existingUserSnap.empty && existingUserSnap.docs[0].id !== user.uid) return false;
              return true;
            };

            void (async () => {
              try {
                // 1. Fast probe of server-side atomic provisioning (2s cap so Starter Tier never stalls login)
                const res = await authFetch('/api/auth/ensure-profile', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    preferredUsername: baseUsername,
                    fullName: fallbackFullName,
                    avatarUrl: fallbackAvatar
                  })
                }, 2000);
                if (currentSeq !== authEventSeq) return;
                if (res.ok) {
                  const data = await res.json().catch(() => null);
                  if (data?.success && data.user) {
                    setProfileSetupError(null);
                    latestPublicUser = data.user;
                    syncMergedUser();
                    return;
                  }
                }
              } catch {
                // Fall back immediately to transactional client provisioning below
              }

              if (currentSeq !== authEventSeq) return;

              try {
                const now = Date.now();
                const candidates: string[] = [baseUsername];
                for (let i = 2; i <= 12; i++) {
                  const suffix = `_${i}`;
                  const trimmed = baseUsername.slice(0, Math.max(3, 30 - suffix.length)).replace(/\.+$/, '') || 'member';
                  candidates.push(`${trimmed}${suffix}`);
                }
                const uidFallback = `user_${user.uid.slice(0, 10).toLowerCase()}`;
                candidates.push(uidFallback);

                let chosenUsername = '';
                // Check preferred base handle first (1 round trip for 99% of logins)
                if (await isCandidateAvailable(candidates[0])) {
                  chosenUsername = candidates[0];
                } else {
                  // Parallel check remaining candidates instead of sequential loop
                  const rest = candidates.slice(1);
                  const availability = await Promise.all(rest.map(c => isCandidateAvailable(c)));
                  const idx = availability.findIndex(Boolean);
                  chosenUsername = idx >= 0 ? rest[idx] : uidFallback;
                }

                let createdPayload: Record<string, any> | null = null;
                let txUsername = chosenUsername;
                const privateUserPayload: Record<string, any> = {
                  email: user.email || '',
                  deposits: 0,
                  suspensionStatus: 'none',
                  isDeleted: false,
                  isRevoked: false
                };

                for (let attempt = 0; attempt < 3; attempt++) {
                  const candidateForAttempt = attempt === 0
                    ? txUsername
                    : attempt === 1
                      ? `${baseUsername.slice(0, 22).replace(/\.+$/, '') || 'member'}_${Math.floor(1000 + Math.random() * 9000)}`
                      : uidFallback;

                  const publicUserPayload: Record<string, any> = {
                    id: user.uid,
                    username: candidateForAttempt,
                    fullName: fallbackFullName,
                    avatarUrl: fallbackAvatar,
                    isVerified: false,
                    verificationStatus: 'unverified',
                    followers: 0,
                    following: 0,
                    followingIds: [],
                    followersIds: [],
                    bio: 'New member at AutoBid.',
                    role: isBootstrapAdmin ? 'admin' : 'user',
                    hasStockInsightsAccess: false,
                    createdAt: now,
                    agreedToTerms: false,
                    onboardingCompleted: false,
                    onboardingStep: 1
                  };

                  try {
                    await runTransaction(db, async (tx) => {
                      const existingUserSnap = await tx.get(userDocRef);
                      if (existingUserSnap.exists()) {
                        createdPayload = existingUserSnap.data() as Record<string, any>;
                        return;
                      }
                      const lockRef = doc(db, 'usernames', candidateForAttempt);
                      const lockSnap = await tx.get(lockRef);
                      if (lockSnap.exists() && lockSnap.data()?.uid !== user.uid) {
                        throw new Error('USERNAME_CONFLICT');
                      }
                      if (!lockSnap.exists()) {
                        tx.set(lockRef, { uid: user.uid, updatedAt: now });
                      }
                      tx.set(userDocRef, publicUserPayload);
                      createdPayload = publicUserPayload;
                    });
                    break;
                  } catch (txErr: any) {
                    if (txErr?.message === 'USERNAME_CONFLICT' && attempt < 2) {
                      continue;
                    }
                    throw txErr;
                  }
                }

                if (currentSeq !== authEventSeq) return;
                if (createdPayload) {
                  setProfileSetupError(null);
                  latestPublicUser = createdPayload;
                  syncMergedUser();
                }

                if (!createdPrivateDoc) {
                  createdPrivateDoc = true;
                  setDoc(userPrivateRef, privateUserPayload, { merge: true }).catch(err =>
                    console.warn('Error creating user_private doc:', err)
                  );
                }
              } catch (err: any) {
                if (currentSeq !== authEventSeq) return;
                const info = buildFirestoreErrorInfo(err, OperationType.WRITE, `users/${user.uid}`);
                console.error('Error creating unique user profile:', JSON.stringify(info));
                isBootstrappingProfile = false;
                setProfileSetupError(err?.message || 'Unable to create your user profile. Please retry.');
              }
            })();
          }
        }, (err) => {
          const info = buildFirestoreErrorInfo(err, OperationType.GET, `users/${user.uid}`);
          console.error('User fetch error:', JSON.stringify(info));
          setProfileSetupError(err?.message || 'Unable to connect to your user profile. Please retry.');
        });

        notifInitializedRef.current = false;
        seenIncomingNotifIdsRef.current.clear();
        let notifFallbackPollTimer: ReturnType<typeof setInterval> | null = null;
        void refreshNotifications(user.uid);

        const notifQ = query(
          collection(db, 'notifications', user.uid, 'items'),
          orderBy('createdAt', 'desc'),
          limit(30)
        );
        const startNotifServerFallback = () => {
          if (notifFallbackPollTimer) return;
          void refreshNotifications(user.uid);
          notifFallbackPollTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            void refreshNotifications(user.uid);
          }, 30000);
        };
        const rawUnsubNotifs = onSnapshot(notifQ, (snap) => {
          const notifs: any[] = [];
          snap.forEach((d) => {
            notifs.push({ id: d.id, ...(d.data() as any) });
          });
          applyNotificationsSnapshotList(notifs, user.uid);
        }, (err: any) => {
          const code = String(err?.code || '').toLowerCase();
          const msg = String(err?.message || '').toLowerCase();
          if (code === 'permission-denied' || msg.includes('missing or insufficient permissions')) {
            try { rawUnsubNotifs(); } catch {}
            startNotifServerFallback();
            return;
          }
          console.warn('Notifications listener fallback:', err?.message || err);
          startNotifServerFallback();
        });
        unsubNotifs = () => {
          try { rawUnsubNotifs(); } catch {}
          if (notifFallbackPollTimer) {
            clearInterval(notifFallbackPollTimer);
            notifFallbackPollTimer = null;
          }
        };
        })();
      } else {
        clearAllAdminCaches();
        syncedOriginUidRef.current = null;
        syncedDeviceUidRef.current = null;
        setDeviceSessionReadyUid(null);
        syncedLanguageUidRef.current = null;
        syncedThemeUidRef.current = null;
        syncedTextSizeUidRef.current = null;
        setPendingVerificationUser(null);
        setProfileSetupError(null);
        setIsAuthenticated(false);
        setCurrentUser(null);
        setProfileUser(null);
        setNotifications([]);
        notifInitializedRef.current = false;
        seenIncomingNotifIdsRef.current.clear();
      }
    });

    return () => {
      authEventSeq++;
      unsubscribeAuth();
      if (unsubUserDoc) unsubUserDoc();
      if (unsubUserPrivateDoc) unsubUserPrivateDoc();
      if (unsubNotifs) unsubNotifs();
    };
  }, [authSyncTick]);

  // Watchdog: reveal Retry option if account setup stays pending > 7s
  useEffect(() => {
    if (!isAuthenticated || currentUser) {
      setProfileSetupSlow(false);
      return;
    }
    const timer = setTimeout(() => setProfileSetupSlow(true), 7000);
    return () => clearTimeout(timer);
  }, [isAuthenticated, currentUser, authSyncTick]);

  // Synchronize server clock offset on load and every 4 minutes
  useEffect(() => {
    return startServerClockSync();
  }, []);

  // Fetch active vehicles once (not concluded, newest 60) and refresh every 4 minutes
  useEffect(() => {
    let cancelled = false;
    const VEHICLES_REFRESH_MS = 4 * 60 * 1000;

    const sortVehiclesList = (list: Vehicle[]) => {
      const now = getServerNow();
      return [...list].sort((a, b) => {
        const aIsUpcoming = (a.startTime && a.startTime > now) || a.status === 'Upcoming';
        const bIsUpcoming = (b.startTime && b.startTime > now) || b.status === 'Upcoming';
        if (aIsUpcoming && !bIsUpcoming) return 1;
        if (!aIsUpcoming && bIsUpcoming) return -1;
        return a.endTime - b.endTime;
      });
    };

    const normalizeDoc = (docSnap: any): Vehicle => {
      const d = docSnap.data();
      const currentUid = auth.currentUser?.uid;
      const sNum = d.stockNumber || generateStockNumber();
      return {
        ...d,
        id: docSnap.id || d.id,
        stockNumber: sNum,
        isOwner: Boolean(currentUid && d.ownerId === currentUid),
      } as Vehicle;
    };

    const runActiveVehiclesQuery = async () => {
      const vehiclesCol = collection(db, 'vehicles');
      if (vehiclesQueryModeRef.current === 'listedAt') {
        try {
          return await getDocs(query(vehiclesCol, where('isConcluded', '==', false), orderBy('listedAt', 'desc'), limit(60)));
        } catch (err: any) {
          if (err?.code === 'failed-precondition') {
            vehiclesQueryModeRef.current = 'endTime';
          } else {
            throw err;
          }
        }
      }
      if (vehiclesQueryModeRef.current === 'endTime') {
        try {
          return await getDocs(query(vehiclesCol, where('isConcluded', '==', false), orderBy('endTime', 'asc'), limit(60)));
        } catch (err: any) {
          if (err?.code === 'failed-precondition') {
            vehiclesQueryModeRef.current = 'plain';
          } else {
            throw err;
          }
        }
      }
      return await getDocs(query(vehiclesCol, where('isConcluded', '==', false), limit(60)));
    };

    const fetchActiveVehicles = async () => {
      try {
        const snapshot = await runActiveVehiclesQuery();
        if (cancelled) return;

        lastVehiclesRefreshAtRef.current = Date.now();
        const vehiclesData: Vehicle[] = [];
        let soundIdx = 0;

        snapshot.forEach((docSnap) => {
          const v = normalizeDoc(docSnap);
          const prevBid = prevVehicleBidsMapRef.current.get(v.id) || 0;
          if (initialVehiclesLoadedRef.current && v.currentBid && v.currentBid > prevBid) {
            playMultiUserRapidClick(soundIdx++);
          }
          prevVehicleBidsMapRef.current.set(v.id, v.currentBid || 0);
          vehiclesData.push(v);
        });

        initialVehiclesLoadedRef.current = true;
        const sorted = sortVehiclesList(vehiclesData);
        setVehicles(sorted);
        setSelectedVehicle(prev => {
          if (!prev) return null;
          const updated = sorted.find(v => v.id === prev.id);
          return updated || prev;
        });
      } catch (err: any) {
        console.warn('Vehicles fetch notice:', err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void fetchActiveVehicles();

    const refreshInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void fetchActiveVehicles();
    }, VEHICLES_REFRESH_MS);

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (Date.now() - lastVehiclesRefreshAtRef.current >= VEHICLES_REFRESH_MS) {
          void fetchActiveVehicles();
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, []);

  // Live single-document listeners (max 3 at a time):
  // - Currently open detail page vehicle (always live while open)
  // - Plus soonest-ending auctions within their last 5 minutes (using server clock offset)
  const { targetLiveIds, nextBoundaryDelayMs } = React.useMemo(() => {
    const now = getServerNow();
    const FIVE_MINUTES_MS = 5 * 60 * 1000;

    // Schedule exact boundary transitions so vehicles entering or leaving the 5-minute window
    // update listeners precisely without needing a polling interval.
    let nextDelay: number | null = null;
    const considerDelay = (delayMs: number) => {
      if (delayMs > 0 && (nextDelay === null || delayMs < nextDelay)) {
        nextDelay = delayMs;
      }
    };

    const endingWithinFiveMins = vehicles
      .filter((v) => {
        if (v.isDeleted || v.isBlacklisted || v.status === 'Blacklisted') return false;
        if (v.isConcluded || v.status === 'Sold') return false;
        if (v.listingType === 'direct' || v.status === 'Direct Sale') return false;
        const isUpcoming = (v.startTime && v.startTime > now) || v.status === 'Upcoming';
        if (isUpcoming) return false;
        if (typeof v.endTime !== 'number') return false;
        const remaining = v.endTime - now;
        if (remaining <= 0) return false;
        if (remaining <= FIVE_MINUTES_MS) {
          considerDelay(remaining + 50);
          return true;
        }
        considerDelay(remaining - FIVE_MINUTES_MS + 50);
        return false;
      })
      .sort((a, b) => a.endTime - b.endTime);

    const detailVehicleId = currentView === 'detail' ? selectedVehicle?.id : null;
    const ids: string[] = [];
    for (const v of endingWithinFiveMins) {
      if (ids.length >= 3) break;
      if (detailVehicleId && v.id === detailVehicleId) continue;
      if (!ids.includes(v.id)) {
        ids.push(v.id);
      }
    }

    return { targetLiveIds: ids, nextBoundaryDelayMs: nextDelay };
  }, [vehicles, currentView, selectedVehicle?.id, liveWindowTick]);

  const liveIdsKey = targetLiveIds.join('|');

  useEffect(() => {
    if (!liveIdsKey) return;
    const ids = liveIdsKey.split('|').filter(Boolean);

    const unsubs: Array<() => void> = ids.map((vid) =>
      onSnapshot(
        doc(db, 'vehicles', vid),
        (docSnap) => {
          if (!docSnap.exists()) return;
          const d = docSnap.data();
          const currentUid = auth.currentUser?.uid;
          const prevBid = prevVehicleBidsMapRef.current.get(vid) || 0;
          if (typeof d.currentBid === 'number' && d.currentBid > prevBid) {
            playMultiUserRapidClick(0);
          }
          if (typeof d.currentBid === 'number') {
            prevVehicleBidsMapRef.current.set(vid, d.currentBid);
          }
          const buildUpdated = (existing?: Vehicle | null): Vehicle => ({
            ...d,
            id: docSnap.id || d.id || vid,
            stockNumber: d.stockNumber || existing?.stockNumber || generateStockNumber(),
            isOwner: Boolean(currentUid && d.ownerId === currentUid),
          } as Vehicle);

          setVehicles((prev) => {
            const existing = prev.find((item) => item.id === vid);
            if (!existing) return prev;
            const updatedVehicle = buildUpdated(existing);
            return prev.map((item) => (item.id === vid ? updatedVehicle : item));
          });
          setSelectedVehicle((prev) => (prev && prev.id === vid ? buildUpdated(prev) : prev));
        },
        (err) => {
          console.warn(`Live vehicle listener (${vid}) notice:`, err);
        }
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [liveIdsKey]);

  useEffect(() => {
    if (nextBoundaryDelayMs === null) return;
    const boundaryTimer = setTimeout(
      () => setLiveWindowTick((t) => t + 1),
      Math.min(nextBoundaryDelayMs, 60 * 60 * 1000)
    );
    return () => clearTimeout(boundaryTimer);
  }, [nextBoundaryDelayMs, liveWindowTick]);

  // Mirror in-memory public user cache instead of streaming the entire 'users' collection
  useEffect(() => {
    setAllUsers(getAllCachedUsers());
    const unsubCache = subscribeUserCache(() => {
      setAllUsers(getAllCachedUsers());
    });
    return unsubCache;
  }, []);

  // Load cached/on-demand users for home search, profile views, follow modals, and discover drawer
  useEffect(() => {
    const clean = (searchQuery || '').trim().replace(/^@+/, '');
    if (currentView !== 'home' || clean.length < 2) return;
    const timer = setTimeout(() => {
      void searchUsersByPrefix(clean, 12);
    }, 280);
    return () => clearTimeout(timer);
  }, [currentView, searchQuery]);

  useEffect(() => {
    if (!showDiscoverDrawer && !(currentView === 'profile' && profileUser?.id && profileUser.id === currentUser?.id)) {
      return;
    }
    const clean = (discoverSearch || '').trim().replace(/^@+/, '');
    if (clean.length >= 2) {
      const timer = setTimeout(() => {
        void searchUsersByPrefix(clean, 20);
      }, 280);
      return () => clearTimeout(timer);
    }
    void fetchUsersSamplePage(20);
  }, [showDiscoverDrawer, discoverSearch, currentView, profileUser?.id, currentUser?.id]);

  useEffect(() => {
    if (!showFollowModal || !profileUser) return;
    const ids = showFollowModal === 'followers'
      ? (profileUser.followersIds || [])
      : (profileUser.followingIds || []);
    if (ids.length > 0) {
      void fetchUsersByIds(ids);
    }
  }, [showFollowModal, profileUser?.id]);

  // Keep viewed profileUser synced in real time with allUsers (so isPrivate/bio/followers stay live)
  useEffect(() => {
    if (!profileUser?.id || allUsers.length === 0) return;
    const latest = allUsers.find(u => u.id === profileUser.id);
    if (!latest) return;
    setProfileUser(prev => {
      if (!prev || prev.id !== latest.id) return prev;
      if (
        prev.isPrivate === latest.isPrivate &&
        prev.followers === latest.followers &&
        prev.following === latest.following &&
        prev.bio === latest.bio &&
        prev.website === latest.website &&
        prev.fullName === latest.fullName &&
        prev.username === latest.username &&
        prev.isVerified === latest.isVerified &&
        prev.avatarUrl === latest.avatarUrl &&
        prev.bannerUrl === latest.bannerUrl
      ) {
        return prev;
      }
      return { ...prev, ...latest };
    });
  }, [allUsers, profileUser?.id]);

  // Listen to unread direct chats for current user
  useEffect(() => {
    if (!currentUser?.id) {
      setUnreadChatCount(0);
      return;
    }
    const q = query(
      collection(db, 'direct_chats'),
      where('participantIds', 'array-contains', currentUser.id)
    );
    const unsub = onSnapshot(q, (snap) => {
      let count = 0;
      snap.forEach((d) => {
        const data = d.data();
        if (data.unreadCount && typeof data.unreadCount[currentUser.id] === 'number') {
          count += data.unreadCount[currentUser.id];
        }
      });
      setUnreadChatCount(count);
    }, (err) => {
      console.warn("Unread direct chats listener error:", err);
    });
    return () => unsub();
  }, [currentUser?.id]);

  const handleLoginSuccess = async (_userData?: { username: string, uid: string }) => {
      const fbUser = auth.currentUser;
      if (fbUser && !(await isVerifiedAuthUser(fbUser))) {
        setPendingVerificationUser(fbUser);
        setIsAuthenticated(false);
        return;
      }
      setPendingVerificationUser(null);
      setCurrentView('home');
  };

  const handleLogout = async () => {
      try {
        await authFetch('/api/sessions/my-devices/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: getOrCreateDeviceId() })
        }).catch(() => {});
      } catch {
        // Proceed with Firebase signOut even if offline
      }
      setDeviceSessionReadyUid(null);
      await signOut(auth);
      clearAllAdminCaches();
      setPendingVerificationUser(null);
      setCurrentView('home');
  };

  const openChat = (target?: User | null) => {
    if (!currentUser) {
      handleViewChange('auth');
      return;
    }
    setChatTargetUser(target || null);
    handleViewChange('chat');
    setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 50);
  };

  const openInfoPage = (section: InfoSectionType) => {
    setActiveInfoSection(section);
    const settingsMap: Record<InfoSectionType, any> = {
      terms: 'LEGAL_AGREEMENT',
      privacy: 'PRIVACY_POLICY',
      cookies: 'COOKIE_POLICY',
      help_center: 'HELP_CENTRE',
      faq: 'FAQS',
      help: 'HELP_GUIDES',
      contact: 'CONTACT_US'
    };
    setSettingsSection(settingsMap[section] || 'INFO_HUB');
    handleViewChange('settings');
    setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 50);
  };

  // Auto-restore active session view from cookies / storage on initial launch
  useEffect(() => {
    const session = getActiveSession();
    if (session && session.view && session.view !== 'home') {
      if (session.view === 'settings' && session.settingsSection) {
        setSettingsSection(session.settingsSection);
      }
      setCurrentView(session.view as ViewState);
    }
  }, []);

  // Restore selected vehicle if returning to a detail session (falls back to single-doc fetch if outside active 60)
  useEffect(() => {
    if (currentView !== 'detail' || selectedVehicle) return;
    const session = getActiveSession();
    if (!session?.vehicleId) return;

    const found = vehicles.find(v => v.id === session.vehicleId);
    if (found) {
      setSelectedVehicle(found);
      return;
    }

    if (isLoading) return;
    let cancelled = false;
    getDoc(doc(db, 'vehicles', session.vehicleId))
      .then((snap) => {
        if (cancelled || !snap.exists()) return;
        const d = snap.data();
        const currentUid = auth.currentUser?.uid;
        setSelectedVehicle({
          ...d,
          id: snap.id || d.id,
          stockNumber: d.stockNumber || generateStockNumber(),
          isOwner: Boolean(currentUid && d.ownerId === currentUid),
        } as Vehicle);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [vehicles, currentView, selectedVehicle, isLoading]);

  // Periodic authenticated session heartbeat every 3 minutes while tab is visible,
  // plus one extra heartbeat whenever the tab becomes visible again.
  useEffect(() => {
    if (!currentUser || !currentUser.id || deviceSessionReadyUid !== currentUser.id) return;
    const HEARTBEAT_INTERVAL_MS = 3 * 60 * 1000;

    const reportHeartbeat = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      authFetch('/api/sessions/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: getOrCreateDeviceId(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
        })
      })
      .then(res => res.json())
      .then(data => {
        if (data && data.revoked === true) {
          console.warn('[Session Security] Session terminated by administrator.');
          signOut(auth).catch(() => {});
          setCurrentUser(null);
          setIsAuthenticated(false);
          setCurrentView('home');
          showToast('Security Alert: Your active session has been terminated by the platform administrator. You have been signed out.', 'error', { skipPersist: true });
        } else if (data && data.deviceLoggedOut === true) {
          signOut(auth).catch(() => {});
          setCurrentUser(null);
          setIsAuthenticated(false);
          setCurrentView('home');
          showToast('This device session was signed out from Login Devices.', 'error', { skipPersist: true });
        }
      })
      .catch(() => {});
    };

    reportHeartbeat();
    const heartbeatInterval = setInterval(reportHeartbeat, HEARTBEAT_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        reportHeartbeat();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      clearInterval(heartbeatInterval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [currentUser?.id, deviceSessionReadyUid]);

  const handleTodaysAuctions = () => {
    setSelectedVehicle(null);
    setAuctionFilter('live');
    if (currentView !== 'home') {
      setCurrentView('home');
    }
    setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 60);
  };

  const handleJoinAuction = () => {
    const now = getServerNow();
    // 1. Identify live auction vehicles first
    const liveVehicles = vehicles.filter(v => {
      if (v.status === 'Sold' || (v.status as string) === 'Sold') return false;
      if (v.isBlacklisted || v.status === 'Blacklisted') return false;
      if (v.listingType === 'direct' || v.status === 'Direct Sale') return false;
      const isUpcoming = (v.startTime && v.startTime > now) || v.status === 'Upcoming';
      if (isUpcoming) return false;
      return v.status === 'Live' || v.status === 'Live Auction' || v.endTime > now;
    });

    let topVehicle: Vehicle | null = null;
    if (liveVehicles.length > 0) {
      // Frequently viewed / highest interest live vehicle
      topVehicle = [...liveVehicles].sort((a, b) => {
        const scoreA = (a.views || 0) + (a.watchCount || 0) * 2 + (a.upcomingBids?.length || 0) * 3;
        const scoreB = (b.views || 0) + (b.watchCount || 0) * 2 + (b.upcomingBids?.length || 0) * 3;
        return scoreB - scoreA;
      })[0];
    } else {
      // If none currently active live, pick the most popular vehicle overall
      const available = vehicles.filter(v => v.status !== 'Sold' && !v.isBlacklisted);
      if (available.length > 0) {
        topVehicle = [...available].sort((a, b) => (b.views || 0) - (a.views || 0))[0];
      }
    }

    if (topVehicle) {
      setSelectedVehicle(topVehicle);
      navigate('detail');
      setTimeout(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }, 50);
    } else {
      setAuctionFilter('live');
      if (currentView !== 'home') {
        setCurrentView('home');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleAuctionCalendar = () => {
    setSelectedVehicle(null);
    setAuctionFilter('upcoming');
    if (currentView !== 'home') {
      setCurrentView('home');
    }
    setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 60);
  };

  const navigate = (view: string) => {
    if (['terms', 'privacy', 'cookies', 'help_center', 'faq', 'help', 'contact', 'legal', 'legal_agreement'].includes(view)) {
      const mapped = (view === 'legal' || view === 'legal_agreement') ? 'terms' : (view as InfoSectionType);
      openInfoPage(mapped);
      return;
    }
    if (view === 'chat') {
        openChat(null);
        return;
    }
    if (view === 'dashboard') {
        setProfileUser(currentUser);
        setProfileTab('auctions');
        handleViewChange('profile');
        return;
    }
    if (view === 'participated') {
        setProfileUser(currentUser);
        setProfileTab('participated');
        handleViewChange('profile');
        return;
    }
    if (view === 'wallet') {
        handleViewChange('wallet');
        return;
    }
    if (view === 'view_tickets') {
        setSettingsSection('VIEW_TICKETS');
        handleViewChange('settings');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }
    if (view === 'settings') {
        setSettingsSection('MENU');
        handleViewChange('settings');
        return;
    }
    setSettingsSection(undefined);
    if (view === 'profile') {
        setProfileUser(currentUser);
    }
    handleViewChange(view as ViewState);
  };

  const hasStockAccess = Boolean(
    currentUser?.role === 'admin' ||
      currentUser?.hasStockInsightsAccess ||
      (currentUser &&
        typeof window !== 'undefined' &&
        localStorage.getItem('hasStockInsightsAccess_' + currentUser.id) === 'true')
  );

  // Movable navigator sequence for swipe / wipe transitions between menus
  const SWIPE_NAV_MENU_ORDER: ViewState[] = ['home', 'search', 'sell', ...(hasStockAccess ? ['stock' as ViewState] : []), 'wallet', 'chat', 'profile'];

  const swipeTouchRef = React.useRef<{ startX: number; startY: number; startTime: number } | null>(null);

  const handleMainTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // Don't trigger swipe navigation if touching inputs, buttons, sliders, horizontal scrollers or modals
    if (
      target.closest('input, textarea, select, button, [role="button"], [data-no-swipe], .overflow-x-auto, .overflow-x-scroll') ||
      showVerificationModal || showArchiveModal || showFollowModal || showDiscoverDrawer || showOtherUserSettingsModal
    ) {
      swipeTouchRef.current = null;
      return;
    }

    if (e.touches.length === 1) {
      swipeTouchRef.current = {
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        startTime: Date.now()
      };
    }
  };

  const handleMainTouchEnd = (e: React.TouchEvent) => {
    if (!swipeTouchRef.current) return;
    const touch = e.changedTouches[0];
    if (!touch) return;

    const deltaX = touch.clientX - swipeTouchRef.current.startX;
    const deltaY = touch.clientY - swipeTouchRef.current.startY;
    const elapsed = Date.now() - swipeTouchRef.current.startTime;
    swipeTouchRef.current = null;

    // Check if on one of the 6 movable nav views
    const currentIndex = SWIPE_NAV_MENU_ORDER.indexOf(currentView);
    if (currentIndex === -1) return;

    // Must be a predominantly horizontal swipe (at least 50px distance, > 1.3x vertical motion, within 650ms)
    // In RTL mode (Arabic/Urdu), visual tabs run right-to-left, so swipe direction inverts symmetrically
    if (elapsed < 650 && Math.abs(deltaX) > 50 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3) {
      const moveForward = isRTL ? deltaX > 0 : deltaX < 0;
      const moveBackward = isRTL ? deltaX < 0 : deltaX > 0;
      if (moveForward && currentIndex < SWIPE_NAV_MENU_ORDER.length - 1) {
        const nextView = SWIPE_NAV_MENU_ORDER[currentIndex + 1];
        navigate(nextView);
        try {
          if (typeof window !== 'undefined' && 'navigator' in window && navigator.vibrate) {
            navigator.vibrate(10);
          }
        } catch {}
      } else if (moveBackward && currentIndex > 0) {
        const prevView = SWIPE_NAV_MENU_ORDER[currentIndex - 1];
        navigate(prevView);
        try {
          if (typeof window !== 'undefined' && 'navigator' in window && navigator.vibrate) {
            navigator.vibrate(10);
          }
        } catch {}
      }
    }
  };

  const handleViewChange = (view: ViewState) => {
    setCurrentView(view);
    window.scrollTo(0, 0);
    saveActiveSession(view, {
      vehicleId: selectedVehicle?.id,
      settingsSection
    });
  };

  const handleVehicleClick = (vehicle: Vehicle) => {
    setSelectedVehicle(vehicle);
    saveActiveSession('detail', { vehicleId: vehicle.id });
    navigate('detail');
  };

  const handleBackToHome = () => {
    setSelectedVehicle(null);
    saveActiveSession('home');
    navigate('home');
  };

  const handleMarkSold = async () => {
    if (!selectedVehicle) return;
    try {
      const res = await authFetch('/api/auctions/mark-sold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: selectedVehicle.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to mark vehicle as sold.');
      }
      const commission = Number(data.commission || 0);
      const deductedCommission = Number(data.deductedCommission ?? commission);
      const unpaidCommission = Number(data.unpaidCommission || 0);
      const finalPrice = Number(data.finalPrice ?? selectedVehicle.currentBid ?? 0);
      setSelectedVehicle({
        ...selectedVehicle,
        status: 'Sold',
        finalSoldPrice: finalPrice,
        commissionAmount: commission,
        isConcluded: true
      } as any);
      showToast(
        unpaidCommission > 0
          ? `Vehicle marked as sold! ₹${deductedCommission.toLocaleString()} commission collected; ₹${unpaidCommission.toLocaleString()} added to pending commission debt.`
          : `Vehicle marked as sold! Commission of ₹${commission.toLocaleString()} deducted from owner's wallet.`,
        'success',
        { skipPersist: true }
      );
      void refreshUserDeals();
    } catch (err: any) {
      console.error("Error marking sold: ", err);
      showToast("Error: " + err.message, 'error', { skipPersist: true });
    }
  };

  // Server-authoritative conversion to Direct Sale (A6)
  const handleConvertToDirectSale = async (vehicleId: string, directPrice: number) => {
    try {
      const res = await authFetch('/api/vehicles/convert-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId, directPrice })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed converting listing to Direct Sale.');
      }

      const patch = {
        listingType: 'direct' as const,
        status: 'Direct Sale' as any,
        directPrice: data.directPrice ?? directPrice,
        startingPrice: data.directPrice ?? directPrice,
        currentBid: data.directPrice ?? directPrice,
        listedAt: data.listedAt ?? Date.now(),
        expiresAt: data.expiresAt,
        endTime: data.endTime,
        isBlacklisted: false
      };

      setVehicles(prev => prev.map(v => v.id === vehicleId ? { ...v, ...patch } : v));
      if (selectedVehicle && selectedVehicle.id === vehicleId) {
        setSelectedVehicle(prev => prev ? { ...prev, ...patch } : null);
      }

      showToast(`Vehicle moved to Vehicles For Sale at ₹${directPrice.toLocaleString()} for 3 months.`, 'success', { skipPersist: true });
    } catch (err: any) {
      console.error("Error shifting vehicle to direct sale:", err);
      showToast("Error shifting vehicle: " + (err.message || 'Unknown error'), 'error', { skipPersist: true });
    }
  };

  const handlePlaceUpcomingBid = async () => {
    if (!selectedVehicle || !currentUser) return;
    if (!currentUser.isVerified && currentUser.role !== 'admin') {
      setShowVerificationModal(true);
      return;
    }
    if (selectedVehicle.ownerId && selectedVehicle.ownerId === currentUser.id) {
      showToast("You cannot place pre-bids on your own vehicle listing.", 'error', { skipPersist: true });
      return;
    }

    const askingPrice = selectedVehicle.startingPrice || selectedVehicle.currentBid;
    try {
      const res = await authFetch('/api/bids/prebid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: selectedVehicle.id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (data.code === 'KYC_REQUIRED') {
          setShowVerificationModal(true);
          return;
        }
        throw new Error(data.error || 'Failed to record pre-bid.');
      }

      const newUpcomingBids = data.upcomingBids || [];
      setSelectedVehicle(prev => prev ? ({ ...prev, upcomingBids: newUpcomingBids }) : null);
      showToast(`Pre-bid registered at ₹${askingPrice.toLocaleString()}. You hold 1st Bidder priority.`, 'success', { skipPersist: true });
    } catch (e: any) {
      console.error("Error saving upcoming pre-bid:", e);
      showToast(e?.message || "Failed to record pre-bid. Please try again.", 'error', { skipPersist: true });
    }
  };

  const handlePlaceBid = async (
    amount: number,
    requestId?: string
  ): Promise<{
    ok: boolean;
    error?: string;
    code?: string;
    currentBid?: number;
    endTime?: number;
    extensionCount?: number;
  }> => {
    if (!selectedVehicle) {
      return { ok: false, error: 'Vehicle not selected.' };
    }
    if (!currentUser) {
      showToast('Please sign in to place a bid.', 'error', { skipPersist: true });
      navigate('auth');
      return { ok: false, error: 'Please sign in to place a bid.' };
    }

    if (!currentUser.isVerified && currentUser.role !== 'admin') {
      setShowVerificationModal(true);
      return { ok: false, code: 'KYC_REQUIRED', error: 'Identity verification required before bidding.' };
    }

    if (selectedVehicle.ownerId && selectedVehicle.ownerId === currentUser.id) {
      const msg = 'You cannot place bids on your own vehicle listing.';
      showToast(msg, 'error', { skipPersist: true });
      return { ok: false, error: msg };
    }

    const availableWallet = Math.max(
      0,
      Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0)
    );
    if (availableWallet < 30) {
      const msg = 'Add at least ₹30 to your wallet to start bidding';
      showToast(msg, 'error', { skipPersist: true });
      return { ok: false, code: 'INSUFFICIENT_WALLET_MIN_30', error: msg };
    }

    const targetVehicleId = selectedVehicle.id;
    const reqId =
      requestId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `bid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

    // Instant mechanical click auditory feedback
    playUserBidPlacedSound();

    const nowMs = Date.now();
    setUserBidVehicleIds((prev) => (prev.includes(targetVehicleId) ? prev : [...prev, targetVehicleId]));

    try {
      const res = await authFetch('/api/bids/place', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId: targetVehicleId, amount, requestId: reqId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (data.code === 'KYC_REQUIRED') {
          setShowVerificationModal(true);
          return { ok: false, code: 'KYC_REQUIRED', error: data.error || 'Identity verification required.' };
        }
        const errMsg = data.error || 'Bid rejected by auction server.';
        showToast(errMsg, 'error', { skipPersist: true });
        return { ok: false, code: data.code, error: errMsg };
      }

      const confirmedBid = Number(data.currentBid || amount);
      const confirmedEndTime = typeof data.endTime === 'number' && data.endTime > 0 ? data.endTime : undefined;
      const confirmedExt = typeof data.extensionCount === 'number' ? data.extensionCount : undefined;

      setSelectedVehicle((prev) => {
        if (!prev || prev.id !== targetVehicleId) return prev;
        if (Number(prev.currentBid || 0) > confirmedBid) {
          return confirmedEndTime && confirmedEndTime > Number(prev.endTime || 0)
            ? { ...prev, endTime: confirmedEndTime, ...(confirmedExt !== undefined ? { extensionCount: confirmedExt } : {}) }
            : prev;
        }
        return {
          ...prev,
          currentBid: confirmedBid,
          userBidStatus: 'winning',
          winningUserId: data.winningUserId || currentUser.id,
          winningUsername: data.winningUsername || currentUser.username,
          winningBidderId: data.winningUserId || currentUser.id,
          lastBidAt: Number(data.lastBidAt || nowMs),
          ...(confirmedEndTime ? { endTime: confirmedEndTime } : {}),
          ...(confirmedExt !== undefined ? { extensionCount: confirmedExt } : {}),
          liveParticipants: Array.from(new Set([...(prev.liveParticipants || []), currentUser.id])),
          bidUserIds: prev.bidUserIds ? [...new Set([...prev.bidUserIds, currentUser.id])] : [currentUser.id]
        };
      });

      setVehicles((prev) =>
        prev.map((v) => {
          if (v.id !== targetVehicleId) return v;
          if (Number(v.currentBid || 0) > confirmedBid) {
            return confirmedEndTime && confirmedEndTime > Number(v.endTime || 0)
              ? { ...v, endTime: confirmedEndTime, ...(confirmedExt !== undefined ? { extensionCount: confirmedExt } : {}) }
              : v;
          }
          return {
            ...v,
            currentBid: confirmedBid,
            userBidStatus: 'winning',
            winningUserId: data.winningUserId || currentUser.id,
            winningUsername: data.winningUsername || currentUser.username,
            winningBidderId: data.winningUserId || currentUser.id,
            lastBidAt: Number(data.lastBidAt || nowMs),
            ...(confirmedEndTime ? { endTime: confirmedEndTime } : {}),
            ...(confirmedExt !== undefined ? { extensionCount: confirmedExt } : {})
          };
        })
      );

      return {
        ok: true,
        currentBid: confirmedBid,
        endTime: confirmedEndTime,
        extensionCount: confirmedExt
      };
    } catch (error: any) {
      const errMsg = error?.message || 'Unable to place bid right now. Please try again.';
      console.warn('[App] Bid placement notice:', errMsg);
      showToast(errMsg, 'error', { skipPersist: true });
      return { ok: false, error: errMsg };
    }
  };

  const handleListVehicle = async (newVehicle: Vehicle) => {
      const activeUserId = auth.currentUser?.uid || currentUser.id;
      const activeUsername = currentUser.username || auth.currentUser?.displayName || 'user';
      const activeName = currentUser.fullName || currentUser.name || activeUsername;

      // Ensure 8-9 digit unique stock number
      const stockNumber = newVehicle.stockNumber || generateStockNumber();

      // Extract and remove static isOwner so it is never saved to Firestore
      const { isOwner: _ignored, ...cleanData } = newVehicle;
      const isStaffPoster = ['admin', 'finance', 'accountant', 'support', 'employee', 'staff', 'moderator', 'manager', 'supervisor'].includes(currentUser?.role || '');
      const vehicleWithOwner = { 
        ...cleanData, 
        ...(isStaffPoster ? {} : { status: VehicleStatus.PENDING_REVIEW, hasStartedLive: false }),
        stockNumber,
        listingFee: 0,
        liveBidDuration: 0,
        boostOption: 'none',
        isConcluded: cleanData.isConcluded ?? false,
        isBlacklisted: cleanData.isBlacklisted ?? false,
        ownerId: activeUserId,
        ownerUsername: activeUsername,
        ownerName: activeName,
      };

      try {
        const vehicleId = newVehicle.id || Date.now().toString();
        const newVehicleRef = doc(collection(db, 'vehicles'), vehicleId);
        const vehicleWithId = { ...vehicleWithOwner, id: vehicleId } as any;
        
        // Remove undefined fields, separate private RC/registration fields, and keep public doc below 1MB limit
        const { publicVehicle, privateDetails } = await prepareVehicleListingPayloads(vehicleWithId);

        try {
          await setDoc(newVehicleRef, publicVehicle);
        } catch (vErr: any) {
          if (String(vErr?.code || vErr?.message || '').toLowerCase().includes('permission')) {
            console.error(
              'Firestore Error: ',
              JSON.stringify(buildFirestoreErrorInfo(vErr, OperationType.CREATE, `vehicles/${vehicleId}`))
            );
          }
          throw vErr;
        }

        if (privateDetails) {
          const privRes = await authFetch(`/api/vehicles/${encodeURIComponent(vehicleId)}/private-details`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(privateDetails),
          });
          const privJson = await privRes.json().catch(() => ({}));
          if (!privRes.ok || !privJson?.success) {
            if (privRes.status === 503) {
              try {
                await setDoc(doc(db, 'vehicles', vehicleId, 'private', 'details'), privateDetails);
              } catch (pErr: any) {
                if (String(pErr?.code || pErr?.message || '').toLowerCase().includes('permission')) {
                  console.error(
                    'Firestore Error: ',
                    JSON.stringify(buildFirestoreErrorInfo(pErr, OperationType.WRITE, `vehicles/${vehicleId}/private/details`))
                  );
                }
                throw pErr;
              }
            } else {
              throw new Error(privJson?.error || 'Failed to save private vehicle details.');
            }
          }
        }

        // Notify live scheduler immediately so Upcoming auctions move to Live Auction on time
        await authFetch(`/api/auctions/${encodeURIComponent(vehicleId)}/sync-own`, {
          method: 'POST',
        }).catch(() => {});

        // Store vehicle & owner summary in 'stock' collection (without private RC details)
        try {
          const stockRecord = buildStockRecord(publicVehicle, currentUser);
          await saveStockRecordToFirestore(stockRecord);
        } catch (sErr) {
          console.warn("[App] Stock record sync error:", sErr);
        }
        
        // Update local state immediately so owner sees it right away
        const localVehicleWithOwnership: Vehicle = {
          ...publicVehicle,
          ...(privateDetails ? {
            vehicleNumber: privateDetails.vehicleNumber,
            rcCardNumber: privateDetails.rcCardNumber,
            rcCardUrl: privateDetails.rcCardUrl,
            rcCardStoragePath: privateDetails.rcCardStoragePath,
          } : {}),
          isOwner: true
        };
        setVehicles(prev => [localVehicleWithOwnership, ...prev.filter(v => v.id !== vehicleWithId.id)]);
      } catch (error: any) {
        console.error("Error listing vehicle: ", error);
        showToast("Failed to list vehicle: " + (error?.message || "Please try again."), 'error', { skipPersist: true });
        throw error;
      }
  };

  const handleUserSearch = (user: User) => {
      primeUserCache(user);
      setProfileUser(user);
      setProfileTab('auctions'); // Reset tab to default when viewing a new user
      navigate('profile');
      if (user?.id) {
        void fetchUserById(user.id, true);
      }
  };

  // Determine font class based on language
  const getFontClass = (lang: string) => {
    switch(lang) {
      case 'Hindi': return 'font-hindi';
      case 'Marathi': return 'font-marathi';
      case 'Sanskrit': return 'font-sanskrit';
      case 'Arabic': return 'font-arabic';
      case 'Urdu': return 'font-urdu';
      case 'Telugu': return 'font-telugu';
      case 'Malayalam': return 'font-malayalam';
      case 'Tamil': return 'font-tamil';
      case 'Gujarati': return 'font-gujarati';
      case 'Punjabi': return 'font-punjabi';
      case 'Odia': return 'font-odia';
      case 'Kannada': return 'font-kannada';
      case '日本語': return 'font-jp';
      default: return 'font-sans';
    }
  };

  const isRTL = ['Arabic', 'Urdu'].includes(currentLanguage);

  // Filter Logic for Home View
  const filteredVehicles = vehicles.filter(v => {
    // Hide deleted vehicles from feed
    if (v.isDeleted) return false;
    // Hide sold vehicles from main feed
    if (v.status === 'Sold' || (v.status as string) === 'Sold') return false; 
    // Hide blacklisted vehicles from active main feed
    if (v.isBlacklisted || v.status === 'Blacklisted' || (v.status as string) === 'Blacklisted') return false;
    // Hide restricted vehicles from public feed unless admin
    if (v.isRestricted && currentUser?.role !== 'admin') return false;
    // Shadow banned: hide from all regular users, but keep visible to vehicle owner & admin
    if (v.isShadowBanned && currentUser?.role !== 'admin' && (!currentUser || currentUser.id !== v.ownerId)) return false;

    const matchesSearch = 
      (v.make || '').toLowerCase().includes((searchQuery || '').toLowerCase()) || 
      (v.model || '').toLowerCase().includes((searchQuery || '').toLowerCase()) ||
      (v.vin || '').toLowerCase().includes((searchQuery || '').toLowerCase()) ||
      `${v.year} ${v.make} ${v.model}`.toLowerCase().includes((searchQuery || '').toLowerCase());
    
    if (!matchesSearch) return false;

    const now = getServerNow();
    const isDirectSale = v.listingType === 'direct' || v.status === 'Direct Sale' || (v.status as any) === 'Direct Sale';
    const isUpcoming = !isDirectSale && ((v.startTime && v.startTime > now) || v.status === 'Upcoming');
    const isLive = !isDirectSale && !isUpcoming && (v.status === 'Live' || v.status === 'Live Auction' || v.endTime > now);

    if (auctionFilter === 'for_sale') {
      return isDirectSale;
    }
    if (auctionFilter === 'live') {
      return isLive;
    }
    if (auctionFilter === 'upcoming') {
      return isUpcoming;
    }
    
    // 'all' shows live auctions, upcoming auctions, and vehicles for sale
    return isLive || isUpcoming || isDirectSale;
  });

  const handleProfileAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentUser?.id) return;
    setIsUpdatingAvatar(true);
    try {
      const compressed = await compressImage(file, 512, 512, 0.78);
      const uploadedUrl = await uploadDataUrlToStorage(compressed.url, 'avatars', currentUser.id);
      await updateDoc(doc(db, 'users', currentUser.id), { avatarUrl: uploadedUrl });
      setCurrentUser(prev => prev ? { ...prev, avatarUrl: uploadedUrl } : prev);
      setProfileUser(prev => prev.id === currentUser.id ? { ...prev, avatarUrl: uploadedUrl } : prev);
      authFetch('/api/notifications/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType: 'profile_image_updated', detail: 'Your profile picture was updated.' })
      }).catch(() => {});
      showToast('Profile picture updated.', 'success', { skipPersist: true });
    } catch (err: any) {
      console.error('Error updating profile picture:', err);
      showToast('Failed to update profile picture: ' + (err?.message || 'Unknown error'), 'error', { skipPersist: true });
    } finally {
      setIsUpdatingAvatar(false);
      if (profileAvatarInputRef.current) profileAvatarInputRef.current.value = '';
    }
  };

  const handleProfileBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentUser?.id) return;
    setIsUpdatingBanner(true);
    try {
      const compressed = await compressImage(file, 1280, 540, 0.76);
      const uploadedUrl = await uploadDataUrlToStorage(compressed.url, 'profile_banners', currentUser.id);
      await updateDoc(doc(db, 'users', currentUser.id), { bannerUrl: uploadedUrl });
      setCurrentUser(prev => prev ? { ...prev, bannerUrl: uploadedUrl } : prev);
      setProfileUser(prev => prev.id === currentUser.id ? { ...prev, bannerUrl: uploadedUrl } : prev);
      authFetch('/api/notifications/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType: 'profile_image_updated', detail: 'Your profile banner image was updated.' })
      }).catch(() => {});
      showToast('Profile banner updated.', 'success', { skipPersist: true });
    } catch (err: any) {
      console.error('Error updating profile banner:', err);
      showToast('Failed to update profile banner: ' + (err?.message || 'Unknown error'), 'error', { skipPersist: true });
    } finally {
      setIsUpdatingBanner(false);
      if (profileBannerInputRef.current) profileBannerInputRef.current.value = '';
    }
  };

  const handleRemoveProfileBanner = async () => {
    if (!currentUser?.id) return;
    setIsUpdatingBanner(true);
    try {
      await updateDoc(doc(db, 'users', currentUser.id), { bannerUrl: '' });
      setCurrentUser(prev => prev ? { ...prev, bannerUrl: '' } : prev);
      setProfileUser(prev => prev.id === currentUser.id ? { ...prev, bannerUrl: '' } : prev);
      authFetch('/api/notifications/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType: 'profile_image_updated', detail: 'Your profile banner image was removed.' })
      }).catch(() => {});
      showToast('Profile banner removed.', 'success', { skipPersist: true });
    } catch (err: any) {
      console.error('Error removing profile banner:', err);
      showToast('Failed to remove profile banner: ' + (err?.message || 'Unknown error'), 'error', { skipPersist: true });
    } finally {
      setIsUpdatingBanner(false);
    }
  };

  const handleFollowToggle = async (targetUser: User) => {
    if (!currentUser?.id || !targetUser?.id) return;
    if (currentUser.id === targetUser.id) return;

    setIsFollowLoading(true);
    try {
      const res = await authFetch(`/api/users/${encodeURIComponent(targetUser.id)}/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to update subscription status.');
      }

      const subscribedNow = Boolean(data.subscribed ?? data.following);
      const nextFollowingIds: string[] = Array.isArray(data.followingIds)
        ? data.followingIds
        : (subscribedNow
          ? Array.from(new Set([...(currentUser.followingIds || []), targetUser.id]))
          : (currentUser.followingIds || []).filter(id => id !== targetUser.id));
      const nextFollowersIds: string[] = Array.isArray(data.targetFollowersIds)
        ? data.targetFollowersIds
        : (subscribedNow
          ? Array.from(new Set([...(targetUser.followersIds || []), currentUser.id]))
          : (targetUser.followersIds || []).filter(id => id !== currentUser.id));

      setCurrentUser(prev => ({
        ...prev,
        following: typeof data.followingCount === 'number' ? data.followingCount : nextFollowingIds.length,
        followingIds: nextFollowingIds
      }));
      setProfileUser(prev => prev.id === targetUser.id ? {
        ...prev,
        followers: typeof data.targetFollowersCount === 'number' ? data.targetFollowersCount : nextFollowersIds.length,
        followersIds: nextFollowersIds
      } : prev);
    } catch (err: any) {
      console.error("Error toggling subscription:", err);
      showToast("Failed to update subscription: " + (err?.message || 'Unknown error'), 'error', { skipPersist: true });
    } finally {
      setIsFollowLoading(false);
    }
  };

  // Helper to determine vehicle auction bidding info & participants
  const getVehicleBiddingMeta = (v: Vehicle) => {
    const vehicleBids = userProfileBids
      .filter(b => b.vehicleId === v.id)
      .sort((a, b) => (b.amount || 0) - (a.amount || 0));

    const highestBidFromCol = vehicleBids[0];

    // Participating user IDs who placed at least one bid on this vehicle
    const participantIds = new Set<string>([
      ...(v.bidUserIds || []),
      ...(v.liveParticipants || []),
      ...vehicleBids.map(b => (b.userId || b.bidderId) as string).filter(Boolean)
    ]);

    // Highest bidder ID & username (reset if compromised)
    const isCompromised = Boolean(v.isCompromised || v.dealStatus === 'cancelled_mutual');
    const winningUserId = isCompromised
      ? null
      : v.winningUserId || (v as any).winningBidderId || highestBidFromCol?.userId || highestBidFromCol?.bidderId || null;
    const winningUsername = isCompromised
      ? ''
      : v.winningUsername || highestBidFromCol?.username || highestBidFromCol?.bidderUsername || 'Leading Bidder';
    const winningAmount = Math.max(v.currentBid || 0, highestBidFromCol?.amount || 0);

    return {
      participantIds: Array.from(participantIds),
      participantCount: participantIds.size,
      winningUserId,
      winningUsername,
      winningAmount,
      vehicleBids
    };
  };

  const handleBlockToggle = async (targetUser: User) => {
    if (!currentUser?.id || !targetUser?.id || currentUser.id === targetUser.id) return;
    setIsBlockLoading(true);
    const prevBlocked = Array.isArray(currentUser.blockedUserIds) ? currentUser.blockedUserIds : [];
    const isAlreadyBlocked = prevBlocked.includes(targetUser.id);
    const nextBlocked = isAlreadyBlocked
      ? prevBlocked.filter(id => id !== targetUser.id)
      : Array.from(new Set([...prevBlocked, targetUser.id]));

    try {
      await setDoc(doc(db, 'user_private', currentUser.id), { blockedUserIds: nextBlocked }, { merge: true });
      setCurrentUser(prev => prev ? { ...prev, blockedUserIds: nextBlocked } : prev);
      showToast(
        isAlreadyBlocked
          ? `Unblocked @${targetUser.username}.`
          : `Blocked @${targetUser.username}.`,
        'success',
        { skipPersist: true }
      );
    } catch (err: any) {
      showToast('Failed to update block status: ' + (err?.message || 'Unknown error'), 'error', { skipPersist: true });
    } finally {
      setIsBlockLoading(false);
    }
  };

  const handleOpenOtherUserSettings = () => {
    setTransferAmountInput('');
    setTransferNoteInput('');
    setTransferFeedback(null);
    setReportReason('Scam or Fraudulent Activity');
    setReportDetails('');
    setReportFeedback(null);
    setShowOtherUserSettingsModal(true);
  };

  const handleTransferVirtualFunds = async (e: React.FormEvent, targetUser: User) => {
    e.preventDefault();
    if (!currentUser?.id || !targetUser?.id) return;
    const numericAmount = Number(transferAmountInput);
    if (!Number.isInteger(numericAmount) || numericAmount < 1 || numericAmount > 50000) {
      setTransferFeedback({ type: 'error', text: 'Enter a whole amount between ₹1 and ₹50,000.' });
      return;
    }

    setIsTransferringFunds(true);
    setTransferFeedback(null);
    try {
      const res = await authFetch('/api/wallet/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientId: targetUser.id,
          amount: numericAmount,
          note: transferNoteInput.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Transfer failed.');
      }
      if (typeof data.newBalance === 'number') {
        setCurrentUser(prev => prev ? { ...prev, deposits: data.newBalance } : prev);
      }
      setTransferAmountInput('');
      setTransferNoteInput('');
      setTransferFeedback({
        type: 'success',
        text: `Transferred ₹${numericAmount.toLocaleString()} to @${targetUser.username}.`
      });
      showToast(`Transferred ₹${numericAmount.toLocaleString()} to @${targetUser.username}.`, 'success', { skipPersist: true });
    } catch (err: any) {
      setTransferFeedback({ type: 'error', text: err?.message || 'Failed to transfer funds.' });
    } finally {
      setIsTransferringFunds(false);
    }
  };

  const handleReportUserSubmit = async (e: React.FormEvent, targetUser: User) => {
    e.preventDefault();
    if (!currentUser?.id || !targetUser?.id) return;
    if (!reportReason.trim()) {
      setReportFeedback({ type: 'error', text: 'Please select a reason to report this user.' });
      return;
    }

    setIsSubmittingReport(true);
    setReportFeedback(null);
    try {
      const res = await authFetch('/api/reports/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUserId: targetUser.id,
          targetUsername: targetUser.username,
          reason: reportReason.trim(),
          details: reportDetails.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to submit report.');
      }
      setReportDetails('');
      setReportFeedback({
        type: 'success',
        text: `Report submitted for @${targetUser.username}. Our moderation team will review it.`
      });
      showToast(`Submitted report for @${targetUser.username}.`, 'success', { skipPersist: true });
    } catch (err: any) {
      setReportFeedback({ type: 'error', text: err?.message || 'Failed to submit report.' });
    } finally {
      setIsSubmittingReport(false);
    }
  };

  // Profile Data Filtering
  const isViewingSelf = Boolean(currentUser && profileUser && profileUser.id === currentUser.id);
  const targetUserId = profileUser?.id || currentUser?.id || '';

  useEffect(() => {
    if (currentView !== 'profile' || !targetUserId) return;
    const viewingOwn = Boolean(currentUser?.id && targetUserId === currentUser.id);
    if (viewingOwn) {
      // Never expose user's own location to themselves
      setProfileAccountInfo({
        createdAt: profileUser?.createdAt || currentUser?.createdAt || null,
        createdState: null,
        createdCountry: null,
        createdDistrict: null
      });
      return;
    }

    setProfileAccountInfo({
      createdAt: profileUser?.createdAt || null,
      createdState: null,
      createdCountry: null,
      createdDistrict: null
    });
    let cancelled = false;
    authFetch(`/api/users/${encodeURIComponent(targetUserId)}/account-info`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        setProfileAccountInfo({
          createdAt: data.createdAt || profileUser?.createdAt || null,
          createdState: data.createdState ?? null,
          createdCountry: data.createdCountry ?? null,
          createdDistrict: data.createdDistrict ?? null
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentView, targetUserId, currentUser?.id]);

  // Lazily fetch historical vehicles and bid records for the viewed profile / archive modal
  useEffect(() => {
    const fetchUid = showArchiveModal ? (currentUser?.id || '') : (currentView === 'profile' ? targetUserId : '');
    if (!fetchUid) return;

    let cancelled = false;
    const currentUid = auth.currentUser?.uid;

    const loadProfileContext = async () => {
      if (fetchUid !== currentUser?.id) {
        void fetchUserById(fetchUid);
      }

      const [ownedSnap, bidVehSnap, wonSnap, bidsSnap] = await Promise.all([
        getDocs(query(collection(db, 'vehicles'), where('ownerId', '==', fetchUid), limit(60))).catch(() => null),
        getDocs(query(collection(db, 'vehicles'), where('bidUserIds', 'array-contains', fetchUid), limit(60))).catch(() => null),
        getDocs(query(collection(db, 'vehicles'), where('winningUserId', '==', fetchUid), limit(60))).catch(() => null),
        getDocs(query(collection(db, 'bids'), where('userId', '==', fetchUid), limit(100))).catch(() => null),
      ]);

      if (cancelled) return;

      const extraMap = new Map<string, Vehicle>();
      [ownedSnap, bidVehSnap, wonSnap].forEach((snap) => {
        if (!snap) return;
        snap.forEach((d) => {
          const data = d.data();
          const vid = d.id || data.id;
          if (vid && !extraMap.has(vid)) {
            extraMap.set(vid, {
              ...data,
              id: vid,
              stockNumber: data.stockNumber || generateStockNumber(),
              isOwner: Boolean(currentUid && data.ownerId === currentUid),
            } as Vehicle);
          }
        });
      });
      setProfileVehiclesExtra(Array.from(extraMap.values()));

      if (bidsSnap) {
        const bList: any[] = [];
        bidsSnap.forEach((d) => bList.push({ id: d.id, ...d.data() }));
        setUserProfileBids(bList);
      }
    };

    void loadProfileContext();

    return () => {
      cancelled = true;
    };
  }, [currentView, targetUserId, showArchiveModal, currentUser?.id]);

  const nowTime = getServerNow();

  // Merge active vehicles with profile-specific concluded/owned vehicles (active list takes precedence for fresh fields)
  const combinedProfilePool = React.useMemo(() => {
    const map = new Map<string, Vehicle>();
    profileVehiclesExtra.forEach((v) => map.set(v.id, v));
    vehicles.forEach((v) => map.set(v.id, v));
    return Array.from(map.values());
  }, [vehicles, profileVehiclesExtra]);

  const profileListings = combinedProfilePool.filter(v => 
    (targetUserId && v.ownerId && v.ownerId === targetUserId) || 
    (Boolean(v.ownerUsername && (profileUser?.username || currentUser?.username) && v.ownerUsername.toLowerCase() === (profileUser?.username || currentUser?.username)?.toLowerCase()))
  );
  const profileAuctionVehicles = profileListings.filter(v => v.listingType !== 'direct' && v.status !== 'Direct Sale' && (v.status as any) !== 'Direct Sale');
  const profileDirectVehicles = profileListings.filter(v => v.listingType === 'direct' || v.status === 'Direct Sale' || (v.status as any) === 'Direct Sale');
  const profileWatchlist = isViewingSelf ? combinedProfilePool.filter(v => v.isWatchlisted) : [];
  
  // Won: vehicle auction bid won by the user (reset if Compromised)
  const profileWon = combinedProfilePool.filter(v => {
    if (v.isCompromised || v.dealStatus === 'cancelled_mutual') return false;
    const isClosed = v.status === 'Sold' || (v.status as string) === 'Ended' || v.endTime <= nowTime;
    const meta = getVehicleBiddingMeta(v);
    const isWinner = meta.winningUserId === targetUserId || (isViewingSelf && v.userBidStatus === 'won') || v.winningBidderId === targetUserId;
    const hasParticipated = meta.participantIds.includes(targetUserId) || (isViewingSelf && userBidVehicleIds.includes(v.id)) || isWinner;
    return isClosed && isWinner && hasParticipated;
  });

  // Lost: user participated in the live auction by placing a bid, but another user won (reset if Compromised).
  // Note: Users who ONLY placed an upcoming pre-bid and did NOT participate in the live auction are NOT considered as lost.
  const profileLost = combinedProfilePool.filter(v => {
    if (v.isCompromised || v.dealStatus === 'cancelled_mutual') return false;
    const isClosed = v.status === 'Sold' || (v.status as string) === 'Ended' || v.endTime <= nowTime;
    if (!isClosed) return false;

    const meta = getVehicleBiddingMeta(v);
    
    // Check active live participation:
    const inLiveParticipants = (v.liveParticipants || []).includes(targetUserId);
    const hasLiveBidRecord = userProfileBids.some(b => b.vehicleId === v.id && (b.userId === targetUserId || b.bidderId === targetUserId));
    const wasLiveFirstBidder = v.firstBidderId === targetUserId;
    const hasActiveLiveParticipation = inLiveParticipants || hasLiveBidRecord || wasLiveFirstBidder || (isViewingSelf && userBidVehicleIds.includes(v.id));

    if (!hasActiveLiveParticipation) {
      return false; // Did not participate in the live auction; not considered lost
    }

    const isWinner = meta.winningUserId === targetUserId || (isViewingSelf && v.userBidStatus === 'won') || v.winningBidderId === targetUserId;
    return !isWinner;
  });

  // Archive filtering (Past concluded auctions: user listings that ended/sold, or past bids where auction concluded)
  const archivedVehicles = combinedProfilePool.filter(v => {
    const isClosed = v.status === 'Sold' || (v.status as string) === 'Ended' || v.endTime <= nowTime;
    if (!isClosed) return false;

    const meta = getVehicleBiddingMeta(v);
    const isOwner = Boolean(currentUser?.id && v.ownerId === currentUser.id);
    const hasBid = Boolean(currentUser?.id && (meta.participantIds.includes(currentUser.id) || userBidVehicleIds.includes(v.id)));

    if (archiveFilter === 'listings') return isOwner;
    if (archiveFilter === 'bids') return hasBid;
    return isOwner || hasBid;
  });

  // Determine which tab to show vehicles for
  let activeProfileVehicles: Vehicle[] = [];
  if (profileTab === 'auctions') {
    if (profileListedFilter === 'auction') activeProfileVehicles = profileAuctionVehicles;
    else if (profileListedFilter === 'direct') activeProfileVehicles = profileDirectVehicles;
    else activeProfileVehicles = profileListings;
  }
  else if (profileTab === 'watchlist') activeProfileVehicles = profileWatchlist;
  else if (profileTab === 'won') activeProfileVehicles = profileWon;
  else if (profileTab === 'lost') activeProfileVehicles = profileLost;


  // Force Authentication & Mandatory Email Verification
  if (!isAuthenticated || pendingVerificationUser) {
      return (
          <div className={`min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4 relative ${getFontClass(currentLanguage)}`} dir={isRTL ? 'rtl' : 'ltr'}>
              <Auth
                initialMode="login"
                onLoginSuccess={handleLoginSuccess}
                pendingVerificationUser={pendingVerificationUser}
                t={t}
              />
          </div>
      );
  }

  // Account Hydration Guard after Firebase Authentication
  if (isAuthenticated && !currentUser) {
      return (
          <div className={`min-h-screen bg-gray-50 flex flex-col items-center justify-center p-6 ${getFontClass(currentLanguage)}`} dir={isRTL ? 'rtl' : 'ltr'}>
              <div className="bg-white border border-gray-200 rounded-lg p-6 max-w-sm w-full text-center shadow-xs space-y-4">
                  {profileSetupError ? (
                    <div className="w-10 h-10 rounded-full bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto">
                      <AlertTriangle className="w-5 h-5" />
                    </div>
                  ) : (
                    <div className="w-10 h-10 border-4 border-red-600 border-t-transparent rounded-full animate-spin mx-auto" />
                  )}
                  <h2 className="text-base font-bold text-gray-900">
                    {profileSetupError ? 'Could not finish account setup' : 'Setting up your account...'}
                  </h2>
                  <p className="text-xs text-gray-500">
                    {profileSetupError
                      ? profileSetupError
                      : profileSetupSlow
                        ? 'This is taking longer than expected. You can retry syncing your profile or sign out.'
                        : 'Syncing your AutoBid profile and wallet preferences.'}
                  </p>
                  <div className="flex flex-col gap-2 pt-1">
                    {(profileSetupError || profileSetupSlow) && (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileSetupError(null);
                          setProfileSetupSlow(false);
                          setAuthSyncTick(prev => prev + 1);
                        }}
                        className="w-full py-2 px-3 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 transition-colors cursor-pointer"
                      >
                        Retry Setup
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="text-xs font-semibold text-gray-600 hover:text-red-600 underline pt-1 cursor-pointer"
                    >
                      Cancel & Sign Out
                    </button>
                  </div>
              </div>
          </div>
      );
  }

  // First-Time User Onboarding Flow: Language -> Terms & Conditions -> Text Size -> Username -> Photo -> Verify ID -> Find People
  const needsOnboarding = currentUser.onboardingCompleted === false || currentUser.agreedToTerms === false;
  if (needsOnboarding && currentView !== 'deleted') {
    return (
      <div className={`min-h-screen font-sans text-gray-900 bg-gray-50 selection:bg-red-100 selection:text-red-900 ${getFontClass(currentLanguage)}`} dir={isRTL ? 'rtl' : 'ltr'}>
        {toastQueue.length > 0 && (
          <div className="fixed top-4 end-4 z-[60] max-w-sm w-[calc(100%-2rem)] flex flex-col gap-2 pointer-events-none">
            {toastQueue.map((item) => {
              const borderCls =
                item.type === 'error'
                  ? 'border-red-300'
                  : item.type === 'warning'
                  ? 'border-amber-300'
                  : item.type === 'info'
                  ? 'border-slate-300'
                  : 'border-emerald-300';
              return (
                <div
                  key={item.id}
                  className={`pointer-events-auto bg-white border ${borderCls} rounded-xl p-3 shadow-md flex items-start gap-2.5 animate-fadeIn`}
                >
                  {item.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  ) : item.type === 'warning' ? (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  ) : item.type === 'info' ? (
                    <Bell className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  )}
                  <p className="text-xs font-medium text-gray-800 flex-1 leading-relaxed">{item.message}</p>
                  <button
                    type="button"
                    onClick={() => dismissToast(item.id)}
                    className="text-gray-400 hover:text-gray-700 shrink-0 cursor-pointer"
                    aria-label="Dismiss notification"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <OnboardingWizard
          currentUser={currentUser}
          currentLanguage={currentLanguage}
          textSizePx={textSizePx}
          t={t}
          onLanguageChange={handleLanguageChange}
          onTextSizeChange={handleTextSizeChange}
          onUserPatched={(patch) => {
            setCurrentUser(prev => (prev ? { ...prev, ...patch } : prev));
            setProfileUser(prev => (prev && prev.id === currentUser.id ? { ...prev, ...patch } : prev));
          }}
          onOpenVerification={() => setShowVerificationModal(true)}
          onFollowToggle={handleFollowToggle}
          isFollowLoading={isFollowLoading}
          onLogout={handleLogout}
        />

        {showVerificationModal && (
          <IdentityVerificationModal
            currentUser={currentUser}
            isOpen={true}
            onClose={() => setShowVerificationModal(false)}
            onVerificationSubmitted={() => {
              setShowVerificationModal(false);
              setCurrentUser(prev => (prev ? { ...prev, verificationStatus: 'pending' } : prev));
              showToast("Verification submitted! Click Continue to Find People.", 'success', { skipPersist: true });
            }}
          />
        )}
      </div>
    );
  }

  const unreadNotificationCount = notifications.filter((n) => !n.read && !n.seen).length;

  const handleOpenNotification = async (notif: AppNotification) => {
    const link = String(notif.link || '').trim();
    const targetVehicleId = notif.vehicleId || (link.startsWith('vehicle_') ? link.replace(/^vehicle_/, '') : '');
    if (targetVehicleId) {
      const existing =
        vehicles.find((v) => v.id === targetVehicleId) ||
        profileVehiclesExtra.find((v) => v.id === targetVehicleId);
      if (existing) {
        handleVehicleClick(existing);
        return;
      }
      try {
        const snap = await getDoc(doc(db, 'vehicles', targetVehicleId));
        if (snap.exists()) {
          handleVehicleClick({ id: snap.id, ...(snap.data() as any) } as Vehicle);
          return;
        }
      } catch {
        // fallback below
      }
    }

    const targetDealId = notif.dealId || (link.startsWith('deal_') ? link.replace(/^deal_/, '') : '');
    if (targetDealId) {
      await handleOpenDealById(targetDealId);
      return;
    }

    if (link === 'wallet' || notif.type === 'wallet_deposit' || notif.type === 'deal_refund') {
      navigate('wallet');
      return;
    }

    if (link === 'chat' || notif.type === 'new_message') {
      if (notif.actorId && notif.actorId !== currentUser?.id) {
        const actor = await fetchUserById(notif.actorId).catch(() => null);
        if (actor) {
          openChat(actor);
          return;
        }
      }
      navigate('chat');
      return;
    }

    if (link === 'admin') {
      navigate('admin');
      return;
    }

    if (link === 'profile' || notif.type === 'new_subscriber') {
      if (notif.actorId && notif.actorId !== currentUser?.id) {
        const actor = await fetchUserById(notif.actorId).catch(() => null);
        if (actor) {
          setProfileUser(actor);
          setProfileTab('auctions');
          handleViewChange('profile');
          return;
        }
      }
      navigate('profile');
      return;
    }

    if (link && link !== 'notifications') {
      navigate(link);
    }
  };

  return (
    <div className={`min-h-screen font-sans text-gray-900 pb-24 md:pb-28 bg-gray-50 selection:bg-red-100 selection:text-red-900 ${getFontClass(currentLanguage)}`} dir={isRTL ? 'rtl' : 'ltr'}>
      <Navbar 
        onNavigate={navigate} 
        activePage={currentView} 
        currentUser={currentUser} 
        currentLanguage={currentLanguage}
        onOpenVerification={() => setShowVerificationModal(true)}
        onLogout={handleLogout}
        unreadChatCount={unreadChatCount}
        unreadNotificationCount={unreadNotificationCount}
        hasStockAccess={hasStockAccess}
      />

      {toastQueue.length > 0 && (
        <div className="fixed top-4 end-4 z-[60] max-w-sm w-[calc(100%-2rem)] flex flex-col gap-2 pointer-events-none">
          {toastQueue.map((item) => {
            const borderCls =
              item.type === 'error'
                ? 'border-red-300'
                : item.type === 'warning'
                ? 'border-amber-300'
                : item.type === 'info'
                ? 'border-slate-300'
                : 'border-emerald-300';
            return (
              <div
                key={item.id}
                className={`pointer-events-auto bg-white border ${borderCls} rounded-xl p-3 shadow-md flex items-start gap-2.5 animate-fadeIn`}
              >
                {item.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                ) : item.type === 'warning' ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                ) : item.type === 'info' ? (
                  <Bell className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <p className="text-xs font-medium text-gray-800 flex-1 leading-relaxed">{item.message}</p>
                <button
                  type="button"
                  onClick={() => dismissToast(item.id)}
                  className="text-gray-400 hover:text-gray-700 shrink-0 cursor-pointer"
                  aria-label="Dismiss notification"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {isQuotaExhausted && (
        <div className="bg-red-600 text-white text-xs px-4 py-2.5 text-center font-medium flex flex-wrap items-center justify-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            <strong>Firestore Daily Quota Exceeded:</strong> Updates are paused until quota reset or billing upgrade.
          </span>
        </div>
      )}

      <main 
        onTouchStart={handleMainTouchStart}
        onTouchEnd={handleMainTouchEnd}
        className="transition-all duration-200"
      >
        {currentUser && currentView !== 'admin' && currentView !== 'deleted' && userDeals.some((d) => d.vehicleExists !== false && ['awaiting_fees', 'active', 'under_review'].includes(d.status)) && (
          <DealAssuranceBanner
            deals={userDeals}
            currentUser={currentUser}
            onOpenDeal={(d) => setActiveWorkspaceDeal(d)}
            onNavigateWallet={() => navigate('wallet')}
            onPayDealFee={handlePayDealFee}
            payingDealId={payingDealId}
          />
        )}
        {currentView === 'home' && (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 pb-20">
            {/* Dynamic Marketing Carousel & Banners */}
            <HomeBannerCarousel onNavigate={handleViewChange} />

            {/* Search & Auction Type Toolbar */}
            <div className="bg-white p-2.5 sm:p-3 rounded-2xl mb-6 flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between border border-slate-200/90 shadow-xs">
              <div className="flex-1 w-full md:w-auto relative">
                <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input 
                  type="text" 
                  placeholder={t.searchPlaceholder}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl ps-10 pe-9 py-2.5 focus:ring-2 focus:ring-red-600/15 focus:border-red-600 focus:bg-white transition-all outline-none text-sm text-slate-900 placeholder:text-slate-400"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl w-full md:w-auto overflow-x-auto scrollbar-hide">
                <button 
                  type="button"
                  onClick={() => setAuctionFilter('all')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${auctionFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {t.allAuctions}
                </button>
                <button 
                  type="button"
                  onClick={() => setAuctionFilter('live')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer ${auctionFilter === 'live' ? 'bg-red-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  <Gavel className="w-3.5 h-3.5" />
                  <span>{t.liveAuctions}</span>
                </button>
                <button 
                  type="button"
                  onClick={() => setAuctionFilter('upcoming')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${auctionFilter === 'upcoming' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {t.upcoming}
                </button>
                <button 
                  type="button"
                  onClick={() => setAuctionFilter('for_sale')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer ${auctionFilter === 'for_sale' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  <Tag className="w-3.5 h-3.5" />
                  <span>Direct Sale</span>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between mb-4 gap-3">
               <div className="flex items-baseline gap-2.5 flex-wrap">
                 <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                   {auctionFilter === 'all' && t.homeTitle}
                   {auctionFilter === 'live' && t.liveAuctions}
                   {auctionFilter === 'upcoming' && t.upcoming}
                   {auctionFilter === 'for_sale' && 'Vehicles For Sale'}
                 </h2>
                 {!isLoading && (
                   <span className="text-slate-500 font-medium text-xs tabular-nums">
                     · {filteredVehicles.length} Vehicles
                   </span>
                 )}
               </div>
               <div className="hidden sm:block text-xs text-slate-500">
                 Sorted by <span className="font-semibold text-slate-800">Ending Soonest</span>
               </div>
            </div>

            {(() => {
              const cleanHomeUserQuery = (searchQuery || '').trim().toLowerCase().replace(/^@+/, '');
              const matchingHomeUsers = cleanHomeUserQuery
                ? allUsers.filter(u =>
                    !u.isDeleted &&
                    u.suspensionStatus !== 'permanent' &&
                    ((u.username || '').toLowerCase().includes(cleanHomeUserQuery) ||
                      (u.fullName || '').toLowerCase().includes(cleanHomeUserQuery))
                  )
                : [];

              return (
                <>
                  {cleanHomeUserQuery && matchingHomeUsers.length > 0 && (
                    <div className="mb-6 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <span className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 tabular-nums">
                          <Users className="w-3.5 h-3.5 text-slate-600" />
                          <span>Matching Profiles ({matchingHomeUsers.length})</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => navigate('search')}
                          className="text-xs font-semibold text-red-600 hover:underline cursor-pointer"
                        >
                          Open Search Directory
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
                        {matchingHomeUsers.slice(0, 8).map(u => (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => handleUserSearch(u)}
                            className="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:border-slate-300 bg-slate-50 hover:bg-white transition-colors text-start cursor-pointer"
                          >
                            <img
                              src={u.avatarUrl || `https://i.pravatar.cc/150?u=${u.id}`}
                              alt={u.username}
                              referrerPolicy="no-referrer"
                              className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <span className="text-xs font-semibold text-slate-900 truncate">@{u.username}</span>
                                {u.isVerified && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                              </div>
                              <p className="text-[11px] text-slate-500 truncate">{u.fullName || 'AutoBid Member'}</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {isLoading ? (
                     <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                       {[...Array(10)].map((_, i) => <VehicleCardSkeleton key={i} />)}
                     </div>
                  ) : filteredVehicles.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                      {filteredVehicles.map(vehicle => (
                        <VehicleCard 
                          key={vehicle.id} 
                          vehicle={vehicle} 
                          onClick={handleVehicleClick} 
                          currentUser={currentUser}
                          t={t}
                        />
                      ))}
                    </div>
                  ) : matchingHomeUsers.length === 0 && (
                    <div className="text-center py-12 px-4 bg-white rounded-2xl border border-slate-200 max-w-xl mx-auto shadow-xs">
                      <div className="w-12 h-12 mx-auto mb-3 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-600">
                        <Package className="w-6 h-6" />
                      </div>
                      <h3 className="text-lg font-semibold text-slate-900">No vehicles listed yet</h3>
                      <p className="text-slate-500 mt-1.5 text-sm max-w-md mx-auto leading-relaxed">
                        {auctionFilter === 'live' 
                          ? "There are currently no live auctions running. Check back soon or list your vehicle." 
                          : auctionFilter === 'for_sale' 
                          ? "No vehicles listed for direct sale yet. You can list one with direct sale options."
                          : "No vehicles currently listed. Be the first to list your vehicle for live auction or direct sale."}
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (!currentUser) {
                              setCurrentView('auth');
                            } else {
                              setCurrentView('sell');
                            }
                          }}
                          className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-xl transition-colors cursor-pointer"
                        >
                          List Your Vehicle
                        </button>
                        {auctionFilter !== 'all' && (
                          <button
                            type="button"
                            onClick={() => setAuctionFilter('all')}
                            className="px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold text-xs rounded-xl transition-colors cursor-pointer"
                          >
                            View All Listings
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}

            {/* Quick Contact AutoBid Support on the Home Page */}
            <div className="mt-10 mb-4 p-5 sm:p-6 rounded-2xl border border-slate-200/90 bg-white shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0">
                  <Headphones className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm sm:text-base font-semibold text-slate-900">Need help with bidding, verification, or legal terms?</h4>
                  <p className="text-xs text-slate-500 mt-0.5">Reach our support desk directly or review platform policies in Settings.</p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto shrink-0">
                <button
                  type="button"
                  onClick={() => openInfoPage('contact')}
                  className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Headphones className="w-3.5 h-3.5" />
                  <span>Contact Support</span>
                </button>
                <button
                  type="button"
                  onClick={() => openInfoPage('terms')}
                  className="px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Legal Terms</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {currentView === 'detail' && (
           isLoading ? (
             <VehicleDetailSkeleton />
           ) : (
             selectedVehicle && (
                <VehicleDetail 
                  vehicle={selectedVehicle} 
                  onBack={handleBackToHome}
                  onPlaceBid={handlePlaceBid}
                  onPlaceUpcomingBid={handlePlaceUpcomingBid}
                  onMarkSold={handleMarkSold}
                  onConvertToDirectSale={handleConvertToDirectSale}
                  onShowToast={showToast}
                  currentUser={currentUser}
                  t={t}
                  onViewProfile={(u) => {
                    setProfileUser(u);
                    setProfileTab('auctions');
                    setCurrentView('profile');
                  }}
                  onFollowToggle={handleFollowToggle}
                  allUsers={allUsers}
                  isFollowLoading={isFollowLoading}
                  onOpenChat={openChat}
                  onMessageSeller={async (sellerUsername) => {
                    const cached = getCachedUserByUsername(sellerUsername);
                    if (cached) {
                      openChat(cached);
                      return;
                    }
                    const fetched = await fetchUserByUsername(sellerUsername);
                    if (fetched) {
                      openChat(fetched);
                      return;
                    }
                    openChat({
                      id: selectedVehicle?.ownerId || `user_${sellerUsername.toLowerCase()}`,
                      username: sellerUsername,
                      fullName: sellerUsername,
                      avatarUrl: '',
                      isVerified: false,
                      verificationStatus: 'unverified',
                      followers: 0,
                      following: 0,
                      bio: '',
                      role: 'user',
                      deposits: 0,
                      createdAt: Date.now()
                    });
                  }}
                  onUpdateVehicle={(patch) => {
                    setSelectedVehicle(prev => prev ? { ...prev, ...patch } : null);
                    setVehicles(prev => prev.map(v => v.id === selectedVehicle.id ? { ...v, ...patch } : v));
                  }}
                  deal={userDeals.find(d => d.vehicleId === selectedVehicle.id) || null}
                  onOpenDeal={(d) => setActiveWorkspaceDeal(d)}
                  onDealUpdated={handleDealUpdated}
                  onPayDealFee={handlePayDealFee}
                  onNavigateWallet={() => navigate('wallet')}
                />
             )
           )
        )}

        {currentView === 'sell' && (
            <SellCar currentUser={currentUser} onNavigate={navigate} onListVehicle={handleListVehicle} />
        )}

        {currentView === 'stock' && (
          (currentUser?.role === 'admin' || currentUser?.hasStockInsightsAccess) ? (
            <StockManagement 
                vehicles={filteredVehicles}
                allUsers={allUsers}
                currentUser={currentUser}
                onSelectVehicle={handleVehicleClick}
                onViewProfile={(u) => {
                  setProfileUser(u);
                  setProfileTab('auctions');
                  setCurrentView('profile');
                }}
                onOpenChat={openChat}
                onNavigate={navigate}
                onDeleteVehicle={(vid, snum) => {
                  setVehicles(prev => prev.filter(v => v.id !== vid && (!snum || v.stockNumber !== snum)));
                  setUserDeals(prev => prev.filter(d => d.vehicleId !== vid));
                  setFeePopupDeal(prev => (prev && prev.vehicleId === vid ? null : prev));
                  setActiveWorkspaceDeal(prev => (prev && prev.vehicleId === vid ? null : prev));
                  if (selectedVehicle && (selectedVehicle.id === vid || (snum && selectedVehicle.stockNumber === snum))) {
                    setSelectedVehicle(null);
                  }
                }}
            />
          ) : (
            <div className="max-w-lg mx-auto px-4 py-12">
              <div className="bg-white border border-gray-200 rounded-lg p-6 sm:p-8 text-center shadow-xs">
                <div className="w-12 h-12 rounded-lg bg-gray-100 border border-gray-200 text-gray-700 flex items-center justify-center mx-auto mb-4">
                  <Package className="w-6 h-6" />
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 bg-gray-100 text-gray-700 border border-gray-200 rounded-lg mb-3 inline-block">
                  Platform Utility Required
                </span>
                <h2 className="text-xl font-bold text-gray-900 mb-2">Stock Insights Locked</h2>
                <p className="text-sm text-gray-600 leading-relaxed mb-6">
                  Direct stock number search and warehouse inventory dossiers require View Stock Insights. Activate it for ₹1,999 from your wallet to unlock this view and add Stock to navigation.
                </p>
                
                <div className="p-4 bg-gray-50 border border-gray-200 rounded-lg mb-6 text-left text-xs text-gray-700 space-y-2">
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Lookup vehicles by 8–9 digit unique stock numbers</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Unlock the Stock tab between Sell and Wallet</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Instant ₹1,999 one-time activation from AutoBid wallet</span>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2 justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsSection('PLATFORM_SERVICES');
                      setCurrentView('settings');
                    }}
                    className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition-colors flex items-center justify-center gap-1.5"
                  >
                    <Zap className="w-4 h-4" />
                    <span>Unlock Stock Insights (₹1,999)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('home')}
                    className="px-4 py-2.5 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 font-semibold text-xs rounded-lg transition-colors"
                  >
                    Return to Auctions
                  </button>
                </div>
              </div>
            </div>
          )
        )}

        {currentView === 'search' && (
            <SearchUsers 
                onSearchUser={handleUserSearch} 
                t={t} 
                vehicles={vehicles}
                onSelectVehicle={handleVehicleClick}
                currentUser={currentUser}
                allUsers={allUsers}
                onFollowToggle={handleFollowToggle}
                isFollowLoading={isFollowLoading}
                onNavigate={navigate}
                onOpenChat={openChat}
            />
        )}

        {currentView === 'wallet' && (
          <WalletView 
            currentUser={currentUser} 
            onNavigate={navigate}
            onShowToast={showToast}
            onUpdateCurrentUser={(updated) => {
              setCurrentUser(prev => prev ? { ...prev, ...updated } : null);
            }}
          />
        )}

        {currentView === 'settings' && (
            <Settings 
                key={`settings-${settingsSection || 'MENU'}`}
                onNavigate={(view) => {
                    navigate(view);
                }} 
                onLogout={handleLogout} 
                currentUser={currentUser} 
                currentLanguage={currentLanguage}
                setLanguage={handleLanguageChange}
                textSizePx={textSizePx}
                setTextSizePx={handleTextSizeChange}
                themeMode={themeMode}
                setThemeMode={handleThemeChange}
                onAccountSwitched={() => {
                  setAuthSyncTick(prev => prev + 1);
                }}
                t={t}
                initialSection={settingsSection || 'MENU'}
                initialInfoTab={activeInfoSection}
                onJoinAuction={handleJoinAuction}
                onTodaysAuctions={handleTodaysAuctions}
                onAuctionCalendar={handleAuctionCalendar}
                onUpdateCurrentUser={(updated) => {
                  setCurrentUser(prev => prev ? { ...prev, ...updated } : null);
                  setProfileUser(prev => (prev && currentUser && prev.id === currentUser.id) ? { ...prev, ...updated } : prev);
                }}
                onOpenAiAgent={() => setIsAiSupportOpen(true)}
            />
        )}

        {currentView === 'profile' && (
          isLoading ? (
            <div className="max-w-3xl mx-auto px-4 py-8 animate-pulse">
               <div className="flex gap-6 items-center mb-6 bg-white p-6 rounded-lg border border-gray-200">
                   <div className="w-20 h-20 rounded-full bg-gray-200 shrink-0"></div>
                   <div className="flex-1 space-y-3">
                       <div className="h-5 w-40 bg-gray-200 rounded-lg"></div>
                       <div className="h-4 w-3/4 bg-gray-200 rounded-lg"></div>
                   </div>
               </div>
               <div className="grid grid-cols-3 gap-2">
                   {[1,2,3,4,5,6].map(i => <div key={i} className="aspect-square bg-gray-200 rounded-lg"></div>)}
               </div>
            </div>
          ) : (
              <div className={`mx-auto px-4 pt-4 pb-20 transition-all duration-200 ${(profileTab === 'dashboard' || profileTab === 'participated') ? 'max-w-5xl' : 'max-w-2xl'}`}>
                {(() => {
                  const profileUserFollowsMe = Boolean(
                    (profileUser.followingIds || []).includes(currentUser.id) ||
                    (currentUser.followersIds || []).includes(profileUser.id)
                  );
                  const isFollowingProfileUser = Boolean((currentUser.followingIds || []).includes(profileUser.id));
                  const isPrivateProfileLocked = Boolean(
                    profileUser.isPrivate &&
                    !isViewingSelf &&
                    currentUser.role !== 'admin' &&
                    !isFollowingProfileUser
                  );
                  const isProfileBlocked = Boolean(!isViewingSelf && profileUser?.id && (currentUser.blockedUserIds || []).includes(profileUser.id));

                  return (
                    <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg mb-4 shadow-xs overflow-hidden">
                      {isViewingSelf && (
                        <>
                          <input
                            ref={profileBannerInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleProfileBannerUpload}
                            className="hidden"
                          />
                          <input
                            ref={profileAvatarInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleProfileAvatarUpload}
                            className="hidden"
                          />
                        </>
                      )}

                      {/* Profile Banner */}
                      <div className="relative h-32 sm:h-44 w-full bg-gradient-to-br from-slate-900 via-slate-800 to-red-950 overflow-hidden">
                        {profileUser.bannerUrl ? (
                          <img
                            src={profileUser.bannerUrl}
                            alt={`@${profileUser.username} banner`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-r from-slate-900 via-slate-800 to-red-950 opacity-95" />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/15 to-transparent pointer-events-none" />

                        {isViewingSelf && (
                          <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
                            <button
                              type="button"
                              disabled={isUpdatingBanner}
                              onClick={() => profileBannerInputRef.current?.click()}
                              className="px-2.5 py-1.5 rounded-lg bg-black/70 hover:bg-black/85 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                            >
                              {isUpdatingBanner ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <ImageIcon className="w-3.5 h-3.5" />
                              )}
                              <span>{profileUser.bannerUrl ? 'Edit Banner' : 'Add Banner'}</span>
                            </button>
                            {profileUser.bannerUrl && (
                              <button
                                type="button"
                                disabled={isUpdatingBanner}
                                onClick={handleRemoveProfileBanner}
                                title="Remove banner"
                                className="p-1.5 rounded-lg bg-black/70 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-60"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="px-4 sm:px-6 pb-5">
                        {/* Avatar + Action Header Row */}
                        <div className="flex items-end justify-between gap-3 -mt-10 sm:-mt-12 mb-3 relative z-10">
                          <div className="relative shrink-0">
                            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full ring-4 ring-white dark:ring-slate-900 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
                              <img
                                src={profileUser.avatarUrl || `https://i.pravatar.cc/150?u=${profileUser.id}`}
                                alt={profileUser.username}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                              {isUpdatingAvatar && (
                                <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white">
                                  <Loader2 className="w-5 h-5 animate-spin" />
                                </div>
                              )}
                            </div>
                            {isViewingSelf && (
                              <button
                                type="button"
                                disabled={isUpdatingAvatar}
                                onClick={() => profileAvatarInputRef.current?.click()}
                                title="Change profile picture"
                                aria-label="Change profile picture"
                                className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-gray-900 hover:bg-black text-white border-2 border-white dark:border-slate-900 flex items-center justify-center shadow-sm transition-colors cursor-pointer disabled:opacity-60"
                              >
                                <Camera className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {isViewingSelf ? (
                            <div className="flex items-center gap-1.5 pt-12 sm:pt-14 shrink-0">
                              <button
                                type="button"
                                onClick={() => { setSettingsSection('MENU'); setCurrentView('settings'); }}
                                className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <SettingsIcon className="w-3.5 h-3.5" />
                                <span>{t.settings || 'Settings'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openInfoPage('help_center')}
                                className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <HelpCircle className="w-3.5 h-3.5" />
                                <span>Help</span>
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 pt-12 sm:pt-14 shrink-0">
                              <button
                                type="button"
                                onClick={handleOpenOtherUserSettings}
                                className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <SettingsIcon className="w-3.5 h-3.5" />
                                <span>{t.settings || 'Settings'}</span>
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Username & Badges */}
                        <div className="flex items-center gap-1.5 flex-wrap mb-3">
                          <span className="text-sm sm:text-base font-bold text-gray-900 truncate">@{profileUser.username}</span>
                          {profileUser.isVerified && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          )}
                          {profileUser.isPrivate && (
                            <span className="text-[11px] bg-gray-100 text-gray-600 font-medium px-2 py-0.5 rounded-lg border border-gray-200 inline-flex items-center gap-1 shrink-0">
                              <Lock className="w-3 h-3" />
                              <span>{t.privateBadge || 'Private'}</span>
                            </span>
                          )}
                          {!isViewingSelf && profileUserFollowsMe && (
                            <span className="text-xs bg-gray-100 text-gray-700 font-medium px-2 py-0.5 rounded-lg border border-gray-200 shrink-0">
                              Subscribed to you
                            </span>
                          )}
                        </div>

                        {/* Stats Row */}
                        <div className="grid grid-cols-5 gap-1.5 sm:gap-2 py-2 border-y border-gray-100 mb-4">
                           <button
                             type="button"
                             className={`flex flex-col items-center p-1.5 rounded-lg transition-colors ${isPrivateProfileLocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-gray-50 cursor-pointer'}`}
                             onClick={() => {
                               if (isPrivateProfileLocked) {
                                 showToast(t.privateAccountLockedTitle || 'This Account is Private', 'error', { skipPersist: true });
                                 return;
                               }
                               setProfileTab('auctions');
                               setProfileListedFilter('all');
                             }}
                           >
                               <span className="font-bold text-sm sm:text-base text-gray-900 tabular-nums">{profileListings.length}</span>
                               <span className="text-[11px] text-gray-500 font-medium">Listed</span>
                           </button>
                           <button
                             type="button"
                             className={`flex flex-col items-center p-1.5 rounded-lg transition-colors ${isPrivateProfileLocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-gray-50 cursor-pointer'}`}
                             onClick={() => {
                               if (isPrivateProfileLocked) {
                                 showToast(t.privateAccountLockedTitle || 'This Account is Private', 'error', { skipPersist: true });
                                 return;
                               }
                               setProfileTab('won');
                             }}
                           >
                               <span className="font-bold text-sm sm:text-base text-emerald-600 tabular-nums">{profileWon.length}</span>
                               <span className="text-[11px] text-emerald-700 font-medium">Won</span>
                           </button>
                           <button
                             type="button"
                             className={`flex flex-col items-center p-1.5 rounded-lg transition-colors ${isPrivateProfileLocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-gray-50 cursor-pointer'}`}
                             onClick={() => {
                               if (isPrivateProfileLocked) {
                                 showToast(t.privateAccountLockedTitle || 'This Account is Private', 'error', { skipPersist: true });
                                 return;
                               }
                               setProfileTab('lost');
                             }}
                           >
                               <span className="font-bold text-sm sm:text-base text-red-600 tabular-nums">{profileLost.length}</span>
                               <span className="text-[11px] text-red-600 font-medium">Lost</span>
                           </button>
                           <button
                             type="button"
                             className={`flex flex-col items-center p-1.5 rounded-lg transition-colors ${isPrivateProfileLocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-gray-50 cursor-pointer'}`}
                             onClick={() => {
                               if (isPrivateProfileLocked) {
                                 showToast(t.privateAccountLockedTitle || 'This Account is Private', 'error', { skipPersist: true });
                                 return;
                               }
                               setShowFollowModal('followers');
                             }}
                           >
                               <span className="font-bold text-sm sm:text-base text-gray-900 tabular-nums">{profileUser.followers || 0}</span>
                               <span className="text-[11px] text-gray-500 font-medium">Subscribers</span>
                           </button>
                           <button
                             type="button"
                             className={`flex flex-col items-center p-1.5 rounded-lg transition-colors ${isPrivateProfileLocked ? 'opacity-60 cursor-not-allowed' : 'hover:bg-gray-50 cursor-pointer'}`}
                             onClick={() => {
                               if (isPrivateProfileLocked) {
                                 showToast(t.privateAccountLockedTitle || 'This Account is Private', 'error', { skipPersist: true });
                                 return;
                               }
                               setShowFollowModal('following');
                             }}
                           >
                               <span className="font-bold text-sm sm:text-base text-gray-900 tabular-nums">{profileUser.following || 0}</span>
                               <span className="text-[11px] text-gray-500 font-medium">Subscribed</span>
                           </button>
                        </div>

                      {/* Bio Section */}
                      <div className="mb-4">
                          <h1 className="font-bold text-gray-900 text-sm mb-0.5">{profileUser.fullName}</h1>
                          {!isPrivateProfileLocked && profileUser.bio && (
                            <div className="text-xs text-gray-700 whitespace-pre-line leading-relaxed">
                               {profileUser.bio}
                            </div>
                          )}
                          {!isPrivateProfileLocked && profileUser.website && (
                              <a href={profileUser.website} target="_blank" rel="noopener noreferrer" className="mt-1 text-xs text-red-600 font-medium hover:underline inline-flex items-center gap-1">
                                  <Link2 className="w-3.5 h-3.5" />
                                  <span>{profileUser.website.replace(/^https?:\/\//, '')}</span>
                              </a>
                          )}
                      </div>

                      {isProfileBlocked && (
                        <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-medium">
                            <Ban className="w-4 h-4 shrink-0" />
                            <span>You have blocked @{profileUser.username}.</span>
                          </div>
                          <button
                            type="button"
                            disabled={isBlockLoading}
                            onClick={() => handleBlockToggle(profileUser)}
                            className="px-2.5 py-1 rounded-md bg-white border border-red-200 text-red-700 font-semibold hover:bg-red-100 cursor-pointer shrink-0"
                          >
                            {t.unblockUser || 'Unblock'}
                          </button>
                        </div>
                      )}

                      {/* ID Verification Status Banner for Self Profile */}
                      {isViewingSelf && !currentUser.isVerified && (
                        <div className="mb-4 p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-700 shrink-0">
                              <ShieldCheck className="w-4 h-4" />
                            </div>
                            <div className="text-left min-w-0">
                              <div className="text-xs font-semibold text-gray-900 truncate">
                                {currentUser.verificationStatus === 'pending' ? 'ID Verification Under Review' : 'ID Verification Required'}
                              </div>
                              <div className="text-xs text-gray-500">
                                {currentUser.verificationStatus === 'pending' 
                                  ? 'Review in progress.' 
                                  : 'Verify your ID to bid and list.'}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowVerificationModal(true)}
                            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg shrink-0 transition-colors cursor-pointer"
                          >
                            {currentUser.verificationStatus === 'pending' ? 'Status' : 'Verify'}
                          </button>
                        </div>
                      )}

                      {/* Profile Action Buttons */}
                      <div className="grid grid-cols-3 gap-2 mb-4">
                           {isViewingSelf ? (
                              <>
                                  <button type="button" onClick={() => { setSettingsSection('EDIT_PROFILE'); setCurrentView('settings'); }} className="bg-gray-100 hover:bg-gray-200 text-gray-900 font-semibold py-2 px-2 rounded-lg text-xs transition-colors border border-gray-200 flex items-center justify-center gap-1.5 cursor-pointer">
                                      <Pencil className="w-3.5 h-3.5" />
                                      <span>{t.editProfile || 'Edit Profile'}</span>
                                  </button>
                                  <button type="button" onClick={() => setShowArchiveModal(true)} className="bg-gray-100 hover:bg-gray-200 text-gray-900 font-semibold py-2 px-2 rounded-lg text-xs transition-colors border border-gray-200 flex items-center justify-center gap-1.5 cursor-pointer">
                                      <Archive className="w-3.5 h-3.5" />
                                      <span>Archive</span>
                                  </button>
                                  <button 
                                      type="button"
                                      onClick={() => setShowDiscoverDrawer(true)} 
                                      className="bg-gray-100 hover:bg-gray-200 text-gray-900 font-semibold py-2 px-2 rounded-lg text-xs transition-colors border border-gray-200 flex items-center justify-center gap-1.5 cursor-pointer"
                                      title="Discover people to subscribe to"
                                  >
                                      <Users className="w-3.5 h-3.5" />
                                      <span>Find People</span>
                                  </button>
                              </>
                           ) : (
                              <>
                                  <button 
                                      type="button"
                                      onClick={() => handleFollowToggle(profileUser)}
                                      disabled={isFollowLoading}
                                      className={`font-semibold py-2 px-3 rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                                        isFollowingProfileUser
                                          ? 'bg-gray-100 hover:bg-red-50 text-gray-800 hover:text-red-600 border border-gray-200'
                                          : 'bg-red-600 hover:bg-red-700 text-white'
                                      }`}
                                  >
                                      {isFollowingProfileUser ? (
                                        <>
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                          <span>Subscribed</span>
                                        </>
                                      ) : (
                                        <>
                                          <Plus className="w-3.5 h-3.5" />
                                          <span>{profileUserFollowsMe ? 'Subscribe Back' : 'Subscribe'}</span>
                                        </>
                                      )}
                                  </button>
                                  <button 
                                      type="button"
                                      disabled={isProfileBlocked}
                                      onClick={() => {
                                        if (isProfileBlocked) {
                                          showToast(`Unblock @${profileUser.username} before sending messages.`, 'error', { skipPersist: true });
                                          return;
                                        }
                                        openChat(profileUser);
                                      }} 
                                      className="bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-900 font-semibold py-2 px-3 rounded-lg text-xs transition-colors border border-gray-200 flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                      <MessageCircle className="w-3.5 h-3.5" />
                                      <span>Message</span>
                                  </button>
                                  <button 
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard.writeText(window.location.origin + '?u=' + profileUser.username);
                                      showToast(`Profile link for @${profileUser.username} copied to clipboard.`, 'success', { skipPersist: true });
                                    }}
                                    title="Share Profile"
                                    className="bg-gray-100 hover:bg-gray-200 text-gray-900 py-2 px-3 rounded-lg border border-gray-200 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                      <Share2 className="w-3.5 h-3.5 text-gray-600" />
                                      <span>Share</span>
                                  </button>
                              </>
                           )}
                      </div>

                      {/* Suggested People to Subscribe */}
                      {isViewingSelf && allUsers.filter(u => u.id !== currentUser.id).length > 0 && (
                        <div className="bg-gray-50 p-3 rounded-lg border border-gray-200">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                              <Users className="w-3.5 h-3.5 text-gray-500" />
                              <span>Suggested People to Subscribe</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowDiscoverDrawer(true)}
                              className="text-xs text-red-600 font-semibold hover:underline cursor-pointer"
                            >
                              See all ({allUsers.filter(u => u.id !== currentUser.id).length})
                            </button>
                          </div>
                          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
                            {allUsers
                              .filter(u => u.id !== currentUser.id)
                              .slice(0, 5)
                              .map(u => {
                                const isFollowing = (currentUser.followingIds || []).includes(u.id);
                                const uFollowsMe = (u.followingIds || []).includes(currentUser.id) || (currentUser.followersIds || []).includes(u.id);

                                return (
                                  <div 
                                    key={u.id}
                                    className="bg-white p-2.5 rounded-lg border border-gray-200 flex flex-col items-center min-w-[120px] max-w-[130px] shrink-0 text-center"
                                  >
                                    <div 
                                      onClick={() => { setProfileUser(u); setProfileTab('auctions'); }}
                                      className="cursor-pointer"
                                    >
                                      <img 
                                        src={u.avatarUrl || `https://i.pravatar.cc/150?u=${u.id}`} 
                                        alt={u.username}
                                        className="w-10 h-10 rounded-full object-cover border border-gray-200 mx-auto mb-1.5"
                                      />
                                      <p className="font-semibold text-gray-900 text-xs truncate w-24">@{u.username}</p>
                                      {uFollowsMe && (
                                        <span className="text-[10px] text-gray-500 block truncate">
                                          Subscribed to you
                                        </span>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleFollowToggle(u)}
                                      disabled={isFollowLoading}
                                      className={`w-full mt-2 text-xs font-semibold py-1 px-2 rounded-lg transition-colors cursor-pointer ${
                                        isFollowing
                                          ? 'bg-gray-100 hover:bg-red-50 text-gray-700 hover:text-red-600 border border-gray-200'
                                          : 'bg-red-600 hover:bg-red-700 text-white'
                                      }`}
                                    >
                                      {isFollowing ? 'Subscribed' : uFollowsMe ? 'Subscribe Back' : 'Subscribe'}
                                    </button>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}
                      </div>
                    </div>
                  );
                })()}

                {/* Private Account Gate for Other Viewers */}
                {Boolean(
                  profileUser.isPrivate &&
                  !isViewingSelf &&
                  currentUser.role !== 'admin' &&
                  !(currentUser.followingIds || []).includes(profileUser.id)
                ) ? (
                  <div className="bg-white border border-gray-200 rounded-lg p-8 text-center space-y-2 shadow-xs">
                    <div className="w-12 h-12 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center mx-auto text-gray-600">
                      <Lock className="w-5 h-5" />
                    </div>
                    <h4 className="font-bold text-gray-900 text-sm">
                      {t.privateAccountLockedTitle || 'This Account is Private'}
                    </h4>
                    <p className="text-xs text-gray-500 max-w-xs mx-auto">
                      {t.privateAccountLockedDesc || `Subscribe to @${profileUser.username} to view their listed vehicles, wins, and auction activity.`}
                    </p>
                  </div>
                ) : (
                  <>
                {/* Profile Tabs */}
                <div className="border-t border-b border-gray-200 bg-white rounded-t-lg px-2">
                    <div className="flex justify-center gap-4 sm:gap-8 overflow-x-auto scrollbar-hide">
                         <button 
                            type="button"
                            onClick={() => setProfileTab('auctions')}
                            className={`flex items-center gap-1.5 py-2.5 border-b-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${profileTab === 'auctions' ? 'border-red-600 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                        >
                            <LayoutGrid className="w-3.5 h-3.5" />
                            <span>Listed</span>
                            <span className="px-1.5 py-0.5 rounded-lg text-[10px] bg-gray-100 text-gray-700 tabular-nums">
                                {profileListings.length}
                            </span>
                        </button>
                        {isViewingSelf && (
                            <button 
                                type="button"
                                onClick={() => setProfileTab('participated')}
                                className={`flex items-center gap-1.5 py-2.5 border-b-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${profileTab === 'participated' ? 'border-red-600 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                            >
                                <Gavel className="w-3.5 h-3.5" />
                                <span>Participated</span>
                            </button>
                        )}
                        {isViewingSelf && (
                            <button 
                                type="button"
                                onClick={() => setProfileTab('watchlist')}
                                className={`flex items-center gap-1.5 py-2.5 border-b-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${profileTab === 'watchlist' ? 'border-red-600 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                            >
                                <Bookmark className="w-3.5 h-3.5" />
                                <span>Saved</span>
                            </button>
                        )}
                        {isViewingSelf && (
                            <button 
                                type="button"
                                onClick={() => setProfileTab('dashboard')}
                                className={`flex items-center gap-1.5 py-2.5 border-b-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${profileTab === 'dashboard' ? 'border-red-600 text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                            >
                                <BarChart3 className="w-3.5 h-3.5" />
                                <span>Dashboard</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* Sub-selector when Vehicle Listed tab is active */}
                {profileTab === 'auctions' && (
                  <div className="flex items-center justify-center gap-2 py-2.5 px-2 bg-white border-b border-gray-200 overflow-x-auto scrollbar-hide mb-3">
                    <button
                      type="button"
                      onClick={() => setProfileListedFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                        profileListedFilter === 'all' 
                          ? 'bg-gray-900 text-white' 
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      <span>All:</span>
                      <span className="tabular-nums">{profileListings.length}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileListedFilter('auction')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                        profileListedFilter === 'auction' 
                          ? 'bg-red-600 text-white' 
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      <Gavel className="w-3 h-3" />
                      <span>Auction:</span>
                      <span className="tabular-nums">{profileAuctionVehicles.length}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileListedFilter('direct')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                        profileListedFilter === 'direct' 
                          ? 'bg-gray-900 text-white' 
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      <Tag className="w-3 h-3" />
                      <span>Direct Sale:</span>
                      <span className="tabular-nums">{profileDirectVehicles.length}</span>
                    </button>
                  </div>
                )}

                {/* Image Grid */}
                {profileTab === 'dashboard' ? (
                     <DashboardView 
                        userVehicles={profileListings} 
                        currentUser={currentUser}
                        onNavigate={navigate}
                        onSelectVehicle={handleVehicleClick}
                     />
                ) : profileTab === 'participated' && isViewingSelf ? (
                     <ParticipatedView
                        currentUser={currentUser}
                        deals={userDeals}
                        onSelectVehicle={handleVehicleClick}
                        onOpenDeal={(d) => setActiveWorkspaceDeal(d)}
                     />
                ) : (
                    <div>
                        {/* Context Banners for Won and Lost Tabs */}
                        {profileTab === 'won' && (
                            <div className="mb-3 mt-2 bg-white border border-emerald-200 rounded-lg p-3 flex items-center justify-between shadow-xs">
                                <div className="flex items-center gap-2.5">
                                    <div className="w-8 h-8 bg-emerald-50 text-emerald-600 border border-emerald-200 rounded-lg flex items-center justify-center shrink-0">
                                        <Trophy className="w-4 h-4" />
                                    </div>
                                    <div>
                                        <h4 className="text-xs font-semibold text-gray-900">Auctions Won</h4>
                                        <p className="text-xs text-gray-500">Vehicles won with the highest stake.</p>
                                    </div>
                                </div>
                                <span className="text-xs font-semibold bg-emerald-600 text-white px-2.5 py-1 rounded-lg tabular-nums">
                                    {profileWon.length} Won
                                </span>
                            </div>
                        )}

                        {profileTab === 'lost' && (
                            <div className="mb-3 mt-2 bg-white border border-red-200 rounded-lg p-3 flex items-center justify-between shadow-xs">
                                <div className="flex items-center gap-2.5">
                                    <div className="w-8 h-8 bg-red-50 text-red-600 border border-red-200 rounded-lg flex items-center justify-center shrink-0">
                                        <X className="w-4 h-4" />
                                    </div>
                                    <div>
                                        <h4 className="text-xs font-semibold text-gray-900">Auctions Lost</h4>
                                        <p className="text-xs text-gray-500">Auctions where another user placed a higher stake.</p>
                                    </div>
                                </div>
                                <span className="text-xs font-semibold bg-red-600 text-white px-2.5 py-1 rounded-lg tabular-nums">
                                    {profileLost.length} Lost
                                </span>
                            </div>
                        )}

                        <div className="grid grid-cols-3 gap-2 md:gap-3 mt-2">
                          {activeProfileVehicles.map(vehicle => {
                             const meta = getVehicleBiddingMeta(vehicle);
                             const isClosed = vehicle.status === 'Sold' || (vehicle.status as string) === 'Ended' || vehicle.endTime <= nowTime;

                             return (
                              <div 
                                 key={vehicle.id} 
                                 onClick={() => handleVehicleClick(vehicle)}
                                 className="relative aspect-square group cursor-pointer overflow-hidden bg-gray-200 rounded-lg border border-gray-200"
                             >
                                 <img 
                                     src={vehicle.images?.[vehicle.coverImageIndex || 0] || `https://picsum.photos/id/${vehicle.imageSeed}/1200/1200`} 
                                     alt={vehicle.model}
                                     className="w-full h-full object-cover"
                                 />
                                 <div className="absolute inset-0 bg-black/65 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-1.5 text-white font-semibold text-xs p-2 text-center">
                                     <div className="flex items-center gap-3 tabular-nums">
                                          <div className="flex items-center gap-1">
                                             <Eye className="w-3.5 h-3.5" />
                                             <span>{vehicle.views || 0}</span>
                                          </div>
                                          <div className="flex items-center gap-1">
                                             <Heart className="w-3.5 h-3.5" />
                                             <span>{vehicle.interestedCount || vehicle.watchCount || 0}</span>
                                          </div>
                                     </div>
                                     <div className="flex flex-col items-center mt-1">
                                          <span className="uppercase text-gray-300 text-[10px]">
                                             {profileTab === 'won' ? (isClosed ? 'Winning Stake' : 'Highest Stake') : profileTab === 'lost' ? 'Winning Stake' : 'Current Bid'}
                                          </span>
                                          <span className="font-bold text-sm text-white tabular-nums">₹{(vehicle.currentBid || 0).toLocaleString()}</span>
                                          {profileTab === 'lost' && (
                                             <span className="text-[10px] text-red-200 mt-0.5 line-clamp-1">
                                               Won by @{meta.winningUsername || vehicle.winningUsername}
                                             </span>
                                          )}
                                          {(profileTab === 'lost' || profileTab === 'won') && meta.participantCount > 0 && (
                                             <span className="text-[10px] text-gray-200 mt-0.5 flex items-center gap-1 tabular-nums">
                                               <Users className="w-3 h-3" />
                                               <span>{meta.participantCount} bidders</span>
                                             </span>
                                          )}
                                     </div>
                                 </div>

                                 {/* Status Badges */}
                                 {profileTab === 'won' && (
                                     <div className="absolute top-2 left-2 bg-emerald-600 text-white text-[10px] font-semibold px-2 py-0.5 rounded-lg flex items-center gap-1">
                                         <Trophy className="w-3 h-3" />
                                         <span>{isClosed ? 'Won' : 'Leading'}</span>
                                     </div>
                                 )}
                                 {profileTab === 'lost' && (
                                     <div className="absolute top-2 left-2 bg-red-600 text-white text-[10px] font-semibold px-2 py-0.5 rounded-lg flex items-center gap-1">
                                         <X className="w-3 h-3" />
                                         <span>Outbid</span>
                                     </div>
                                 )}
                                 {profileTab !== 'won' && profileTab !== 'lost' && vehicle.status === 'Live Auction' && (
                                     <div className="absolute top-2 right-2 w-2.5 h-2.5 bg-red-600 rounded-full border border-white"></div>
                                 )}
                                 {profileTab !== 'won' && profileTab !== 'lost' && vehicle.status === 'Pending Review' && (
                                     <div className="absolute top-2 left-2 bg-gray-900 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded-lg">Pending</div>
                                 )}
                              </div>
                             );
                          })}
                          {activeProfileVehicles.length === 0 && (
                              <div className="col-span-3 py-12 text-center text-gray-500 text-sm border border-gray-200 rounded-lg bg-white p-6">
                                  {profileTab === 'won' ? (
                                      <div className="flex flex-col items-center">
                                          <Trophy className="w-8 h-8 text-gray-400 mb-2" />
                                          <h5 className="font-semibold text-gray-900 text-sm mb-1">No Won Auctions Yet</h5>
                                          <p className="text-xs text-gray-500 max-w-sm mx-auto">When you hold the highest stake in a concluded auction, the vehicle will appear here.</p>
                                      </div>
                                  ) : profileTab === 'lost' ? (
                                      <div className="flex flex-col items-center">
                                          <Clock className="w-8 h-8 text-gray-400 mb-2" />
                                          <h5 className="font-semibold text-gray-900 text-sm mb-1">No Lost Auctions</h5>
                                          <p className="text-xs text-gray-500 max-w-sm mx-auto">Auctions where another participant placed a higher stake will appear here.</p>
                                      </div>
                                  ) : profileTab === 'watchlist' ? (
                                      "No saved vehicles yet."
                                  ) : isViewingSelf ? (
                                      "No vehicles found in this section."
                                  ) : (
                                      "This user has no active auctions."
                                  )}
                              </div>
                          )}
                        </div>
                    </div>
                )}
                </>
                )}
            </div>
          )
        )}

      {/* Auction & Activity Archive Modal */}
      {showArchiveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white border border-gray-200 rounded-lg max-w-lg w-full max-h-[85vh] flex flex-col shadow-sm overflow-hidden">
            {/* Header */}
            <div className="p-4 border-b border-gray-200 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-gray-100 text-gray-700 border border-gray-200 flex items-center justify-center shrink-0">
                  <Archive className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-semibold text-gray-900 text-sm">Auction & Activity Archive</h3>
                  <p className="text-xs text-gray-500">Your historical record of completed auctions and bids</p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setShowArchiveModal(false)}
                className="w-8 h-8 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Filter Chips */}
            <div className="p-3 bg-gray-50 border-b border-gray-200 flex gap-2 overflow-x-auto scrollbar-hide">
              <button
                type="button"
                onClick={() => setArchiveFilter('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  archiveFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-100 border border-gray-200'
                }`}
              >
                All Archived (<span className="tabular-nums">{archivedVehicles.length}</span>)
              </button>
              <button
                type="button"
                onClick={() => setArchiveFilter('listings')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  archiveFilter === 'listings' ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-100 border border-gray-200'
                }`}
              >
                Closed Listings
              </button>
              <button
                type="button"
                onClick={() => setArchiveFilter('bids')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  archiveFilter === 'bids' ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-100 border border-gray-200'
                }`}
              >
                Concluded Bids
              </button>
            </div>

            {/* Content List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {archivedVehicles.length === 0 ? (
                <div className="py-12 text-center text-gray-500">
                  <div className="w-12 h-12 mx-auto mb-3 bg-gray-100 text-gray-500 border border-gray-200 rounded-lg flex items-center justify-center">
                    <Archive className="w-5 h-5" />
                  </div>
                  <h4 className="font-semibold text-gray-900 text-sm mb-1">Archive is Empty</h4>
                  <p className="text-xs text-gray-500 max-w-xs mx-auto">
                    Concluded vehicle auctions you listed or bid on will appear here.
                  </p>
                </div>
              ) : (
                archivedVehicles.map(vehicle => {
                  const meta = getVehicleBiddingMeta(vehicle);
                  const isCompromised = Boolean(vehicle.isCompromised || vehicle.dealStatus === 'cancelled_mutual');
                  const isUserWinner = !isCompromised && Boolean(currentUser?.id && (meta.winningUserId === currentUser.id || vehicle.userBidStatus === 'won'));
                  const isUserOwner = Boolean(currentUser && vehicle.ownerId === currentUser.id);

                  return (
                    <div 
                      key={vehicle.id}
                      onClick={() => {
                        handleVehicleClick(vehicle);
                        setShowArchiveModal(false);
                      }}
                      className="p-3 bg-white border border-gray-200 hover:border-gray-300 rounded-lg transition-colors cursor-pointer flex items-center gap-3"
                    >
                      <img 
                        src={vehicle.images?.[vehicle.coverImageIndex || 0] || `https://picsum.photos/id/${vehicle.imageSeed}/600/600`} 
                        alt={vehicle.model}
                        className="w-16 h-16 rounded-lg object-cover bg-gray-100 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <h4 className="font-semibold text-gray-900 text-sm truncate mb-0.5">
                          {vehicle.year} {vehicle.make} {vehicle.model}
                        </h4>
                        <div className="flex items-center gap-2 text-xs text-gray-500 mb-1.5 tabular-nums">
                          <span className="font-semibold text-gray-800">
                            Final: ₹{(vehicle.currentBid || 0).toLocaleString()}
                          </span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3 h-3" />
                            <span>{meta.participantCount} bidders</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {isUserOwner && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-gray-100 text-gray-700 border border-gray-200">
                              Your Listing ({isCompromised ? 'Compromised' : vehicle.status || 'Closed'})
                            </span>
                          )}
                          {!isUserOwner && isCompromised && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
                              <span>Compromised</span>
                            </span>
                          )}
                          {!isUserOwner && !isCompromised && isUserWinner && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                              <Trophy className="w-3 h-3" />
                              <span>Won Auction</span>
                            </span>
                          )}
                          {!isUserOwner && !isCompromised && !isUserWinner && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-red-50 text-red-700 border border-red-200 inline-flex items-center gap-1">
                              <X className="w-3 h-3" />
                              <span>Outbid by @{meta.winningUsername}</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-gray-400 shrink-0" />
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="p-3.5 border-t border-gray-200 bg-gray-50 flex justify-end">
              <button
                type="button"
                onClick={() => setShowArchiveModal(false)}
                className="px-4 py-2 bg-gray-900 hover:bg-black text-white font-semibold text-xs rounded-lg transition-colors cursor-pointer"
              >
                Close Archive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Social Subscribers / Subscribed Modal */}
      {showFollowModal && !(profileUser?.isPrivate && !isViewingSelf && currentUser.role !== 'admin' && !(currentUser.followingIds || []).includes(profileUser.id)) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white border border-gray-200 rounded-lg max-w-sm w-full max-h-[80vh] flex flex-col shadow-sm overflow-hidden">
            {/* Header */}
            <div className="p-4 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm capitalize">
                  {showFollowModal === 'followers' ? 'Subscribers' : 'Subscribed'}
                </h3>
                <p className="text-xs text-gray-500">@{profileUser.username}</p>
              </div>
              <button 
                type="button"
                onClick={() => setShowFollowModal(null)}
                className="w-7 h-7 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* User List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {(() => {
                const userList = allUsers.filter(u => {
                  if (showFollowModal === 'followers') {
                    return (profileUser.followersIds || []).includes(u.id) || (u.followingIds || []).includes(profileUser.id);
                  } else {
                    return (profileUser.followingIds || []).includes(u.id);
                  }
                });

                if (userList.length === 0) {
                  return (
                    <div className="py-10 text-center text-gray-500">
                      <Users className="w-8 h-8 text-gray-400 mx-auto mb-2" />
                      <p className="font-semibold text-gray-900 text-sm">
                        {showFollowModal === 'followers' ? 'No subscribers yet' : 'Not subscribed to anyone yet'}
                      </p>
                      <p className="text-xs text-gray-500 mt-1 mb-4">
                        {showFollowModal === 'followers' 
                          ? `@${profileUser.username} doesn't have any subscribers yet.` 
                          : `@${profileUser.username} hasn't subscribed to any accounts yet.`}
                      </p>
                      {currentUser && profileUser.id === currentUser.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowFollowModal(null);
                            setShowDiscoverDrawer(true);
                          }}
                          className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs rounded-lg transition-colors cursor-pointer"
                        >
                          Find People to Subscribe
                        </button>
                      )}
                    </div>
                  );
                }

                return userList.map(u => {
                  const isFollowingThisUser = Boolean(currentUser && (currentUser.followingIds || []).includes(u.id));
                  const uFollowsMe = Boolean(
                    currentUser && (
                      (u.followingIds || []).includes(currentUser.id) || 
                      (currentUser.followersIds || []).includes(u.id)
                    )
                  );
                  const isMe = Boolean(currentUser && u.id === currentUser.id);

                  return (
                    <div key={u.id} className="flex items-center justify-between gap-3">
                      <div 
                        onClick={() => {
                          setProfileUser(u);
                          setProfileTab('auctions');
                          setShowFollowModal(null);
                        }}
                        className="flex items-center gap-3 cursor-pointer flex-1 min-w-0"
                      >
                        <img 
                          src={u.avatarUrl || `https://i.pravatar.cc/150?u=${u.id}`} 
                          alt={u.username} 
                          className="w-10 h-10 rounded-full object-cover border border-gray-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-semibold text-gray-900 text-xs truncate">@{u.username}</p>
                            {u.isVerified && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            )}
                            {uFollowsMe && (
                              <span className="text-[10px] bg-gray-100 text-gray-700 font-medium px-1.5 py-0.5 rounded-lg border border-gray-200">
                                Subscribed to you
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 truncate">{u.fullName}</p>
                        </div>
                      </div>

                      {!isMe && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setShowFollowModal(null);
                              openChat(u);
                            }}
                            className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 transition-colors flex items-center justify-center cursor-pointer"
                            title={`Chat with @${u.username}`}
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleFollowToggle(u)}
                            disabled={isFollowLoading}
                            className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer ${
                              isFollowingThisUser
                                ? 'bg-gray-100 hover:bg-red-50 text-gray-700 hover:text-red-600 border border-gray-200'
                                : 'bg-red-600 hover:bg-red-700 text-white'
                            }`}
                          >
                            {isFollowingThisUser ? (
                              'Subscribed'
                            ) : (
                              <>
                                <Plus className="w-3 h-3" />
                                <span>{uFollowsMe ? 'Subscribe Back' : 'Subscribe'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Discover & Subscribe Community Users Modal */}
      {showDiscoverDrawer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white border border-gray-200 rounded-lg max-w-md w-full max-h-[85vh] flex flex-col shadow-sm overflow-hidden">
            {/* Header */}
            <div className="p-4 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-gray-700" />
                  <span>Discover People to Subscribe</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">Find sellers, collectors, and community members</p>
              </div>
              <button 
                type="button"
                onClick={() => {
                  setShowDiscoverDrawer(false);
                  setDiscoverSearch('');
                }}
                className="w-7 h-7 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Search Input */}
            <div className="p-3 border-b border-gray-200 bg-gray-50">
              <div className="relative">
                <input
                  type="text"
                  placeholder="Search members by username or name..."
                  value={discoverSearch}
                  onChange={(e) => setDiscoverSearch(e.target.value)}
                  className="w-full ps-9 pe-4 py-2 bg-white border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-red-600 focus:border-red-600"
                />
                <Search className="w-3.5 h-3.5 text-gray-400 absolute start-3 top-2.5 pointer-events-none" />
              </div>
            </div>

            {/* Candidate User List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {(() => {
                const query = discoverSearch.toLowerCase().trim().replace(/^@+/, '');
                const candidates = allUsers.filter(u => {
                  if (u.isDeleted || u.suspensionStatus === 'permanent') return false;
                  if (currentUser && u.id === currentUser.id) return false;
                  if (!query) return true;
                  return (u.username || '').toLowerCase().includes(query) || (u.fullName || '').toLowerCase().includes(query);
                });

                if (candidates.length === 0) {
                  return (
                    <div className="py-10 text-center text-gray-500">
                      <Search className="w-8 h-8 text-gray-400 mx-auto mb-2" />
                      <p className="font-semibold text-gray-900 text-sm">No members found</p>
                      <p className="text-xs text-gray-500 mt-1">Try another search keyword.</p>
                    </div>
                  );
                }

                return candidates.map(u => {
                  const isFollowing = Boolean(currentUser && (currentUser.followingIds || []).includes(u.id));
                  const uFollowsMe = Boolean(
                    currentUser && (
                      (u.followingIds || []).includes(currentUser.id) || 
                      (currentUser.followersIds || []).includes(u.id)
                    )
                  );

                  return (
                    <div key={u.id} className="flex items-center justify-between gap-3 p-2 rounded-lg hover:bg-gray-50 transition-colors border border-transparent hover:border-gray-200">
                      <div 
                        onClick={() => {
                          setProfileUser(u);
                          setProfileTab('auctions');
                          setShowDiscoverDrawer(false);
                          setDiscoverSearch('');
                        }}
                        className="flex items-center gap-3 cursor-pointer flex-1 min-w-0"
                      >
                        <img 
                          src={u.avatarUrl || `https://i.pravatar.cc/150?u=${u.id}`} 
                          alt={u.username}
                          className="w-10 h-10 rounded-full object-cover border border-gray-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-semibold text-gray-900 text-xs truncate">@{u.username}</p>
                            {u.isVerified && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            )}
                            {uFollowsMe && (
                              <span className="text-[10px] bg-gray-100 text-gray-700 font-medium px-1.5 py-0.5 rounded-lg border border-gray-200">
                                Subscribed to you
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 truncate">{u.fullName}</p>
                          <span className="text-[11px] text-gray-400 tabular-nums">{u.followers || 0} subscribers</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleFollowToggle(u)}
                        disabled={isFollowLoading}
                        className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 shrink-0 cursor-pointer ${
                          isFollowing
                            ? 'bg-gray-100 hover:bg-red-50 text-gray-700 hover:text-red-600 border border-gray-200'
                            : 'bg-red-600 hover:bg-red-700 text-white'
                        }`}
                      >
                        {isFollowing ? (
                          'Subscribed'
                        ) : (
                          <>
                            <Plus className="w-3 h-3" />
                            <span>{uFollowsMe ? 'Subscribe Back' : 'Subscribe'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Other User Settings Modal (Location, Account Created, Transfer Funds, Report, Block) */}
      {showOtherUserSettingsModal && profileUser && currentUser && profileUser.id !== currentUser.id && (() => {
        const isOtherBlocked = Boolean((currentUser.blockedUserIds || []).includes(profileUser.id));
        const modalCreatedAt = profileAccountInfo?.createdAt || profileUser.createdAt;
        const modalCountry = profileAccountInfo?.createdCountry || null;
        const modalState = profileAccountInfo?.createdState || null;
        const modalDistrict = profileAccountInfo?.createdDistrict || null;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
            onClick={() => setShowOtherUserSettingsModal(false)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="other-user-settings-title"
          >
            <div
              className="bg-white border border-gray-200 rounded-lg max-w-md w-full max-h-[88vh] flex flex-col shadow-lg overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="p-4 border-b border-gray-200 bg-gray-50 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <SettingsIcon className="w-4 h-4 text-gray-700 shrink-0" />
                  <div className="min-w-0">
                    <h3 id="other-user-settings-title" className="text-sm font-bold text-gray-900 truncate">
                      @{profileUser.username} · {t.settings || 'Settings'}
                    </h3>
                    <p className="text-[11px] text-gray-500 truncate">
                      Account details, location, virtual transfer & safety controls
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOtherUserSettingsModal(false)}
                  className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-600 cursor-pointer shrink-0"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 overflow-y-auto flex-1 space-y-4">
                {/* 1. About This Account & Location (Visible only to other users) */}
                <div className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-gray-600" />
                    <span>{t.aboutAccount || 'About This Account'}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="bg-white border border-gray-200 rounded-md p-2.5 flex items-center gap-2">
                      <Calendar className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] text-gray-500">{t.accountCreated || 'Account Created'}</div>
                        <div className="font-semibold text-gray-900 truncate tabular-nums">
                          {modalCreatedAt
                            ? new Date(modalCreatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
                            : 'Not recorded'}
                        </div>
                      </div>
                    </div>
                    <div className="bg-white border border-gray-200 rounded-md p-2.5 flex items-center gap-2">
                      <Globe className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] text-gray-500">{t.accountCountry || 'Country'}</div>
                        <div className="font-semibold text-gray-900 truncate">
                          {modalCountry || 'Not recorded'}
                        </div>
                      </div>
                    </div>
                    <div className="bg-white border border-gray-200 rounded-md p-2.5 flex items-center gap-2">
                      <MapPin className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] text-gray-500">{t.accountState || 'State'}</div>
                        <div className="font-semibold text-gray-900 truncate">
                          {modalState || 'Not recorded'}
                        </div>
                      </div>
                    </div>
                    <div className="bg-white border border-gray-200 rounded-md p-2.5 flex items-center gap-2">
                      <MapPin className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] text-gray-500">{t.accountDistrict || 'District / Town / Village'}</div>
                        <div className="font-semibold text-gray-900 truncate">
                          {modalDistrict || 'Not recorded'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Transfer Virtual Funds Directly to User */}
                <form onSubmit={(e) => handleTransferVirtualFunds(e, profileUser)} className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                      <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{t.transferFunds || 'Transfer Funds'}</span>
                    </div>
                    <span className="text-[11px] text-gray-500 tabular-nums">
                      Balance: <strong className="text-gray-900">₹{(currentUser.deposits || 0).toLocaleString()}</strong>
                    </span>
                  </div>

                  {transferFeedback && (
                    <div className={`p-2.5 rounded-md text-xs font-medium border ${
                      transferFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}>
                      {transferFeedback.text}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="relative">
                      <span className="absolute start-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500">₹</span>
                      <input
                        type="number"
                        min={1}
                        max={50000}
                        step={1}
                        required
                        disabled={isOtherBlocked || isTransferringFunds}
                        value={transferAmountInput}
                        onChange={(e) => setTransferAmountInput(e.target.value)}
                        placeholder="Enter virtual amount (INR, max ₹50,000)"
                        className="w-full ps-7 pe-3 py-2 bg-white border border-gray-200 rounded-lg text-xs text-gray-900 tabular-nums focus:outline-none focus:border-red-600"
                      />
                    </div>
                    <input
                      type="text"
                      maxLength={140}
                      disabled={isOtherBlocked || isTransferringFunds}
                      value={transferNoteInput}
                      onChange={(e) => setTransferNoteInput(e.target.value)}
                      placeholder="Optional note (e.g. Auction token, settlement)"
                      className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs text-gray-900 focus:outline-none focus:border-red-600"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isOtherBlocked || isTransferringFunds || !transferAmountInput}
                    className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      {isOtherBlocked
                        ? 'Unblock user to transfer funds'
                        : isTransferringFunds
                        ? 'Transferring...'
                        : `Send Virtual Funds to @${profileUser.username}`}
                    </span>
                  </button>
                </form>

                {/* 3. Report User */}
                <form onSubmit={(e) => handleReportUserSubmit(e, profileUser)} className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 space-y-2.5">
                  <div className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                    <Flag className="w-3.5 h-3.5 text-amber-600" />
                    <span>{t.reportUser || 'Report User'}</span>
                  </div>

                  {reportFeedback && (
                    <div className={`p-2.5 rounded-md text-xs font-medium border ${
                      reportFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}>
                      {reportFeedback.text}
                    </div>
                  )}

                  <select
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    disabled={isSubmittingReport}
                    className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs text-gray-900 focus:outline-none focus:border-red-600"
                  >
                    <option value="Scam or Fraudulent Activity">Scam or Fraudulent Activity</option>
                    <option value="Fake or Impersonation Account">Fake or Impersonation Account</option>
                    <option value="Harassment or Abusive Behavior">Harassment or Abusive Behavior</option>
                    <option value="Spam or Misleading Listings">Spam or Misleading Listings</option>
                    <option value="Inappropriate Content">Inappropriate Content</option>
                    <option value="Other">Other</option>
                  </select>

                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    disabled={isSubmittingReport}
                    placeholder="Additional details (optional)..."
                    className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs text-gray-900 focus:outline-none focus:border-red-600"
                  />

                  <button
                    type="submit"
                    disabled={isSubmittingReport}
                    className="w-full py-2 px-3 rounded-lg bg-white hover:bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>{isSubmittingReport ? 'Submitting Report...' : (t.reportUser || 'Report User')}</span>
                  </button>
                </form>

                {/* 4. Block / Unblock User */}
                <div className="bg-gray-50 border border-gray-200 rounded-lg p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-900">
                      {isOtherBlocked ? `Blocked @${profileUser.username}` : `Block @${profileUser.username}`}
                    </div>
                    <p className="text-[11px] text-gray-500">
                      {isOtherBlocked
                        ? 'Unblock to allow direct messages and transfers.'
                        : 'Prevent direct messages and fund transfers with this user.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isBlockLoading}
                    onClick={() => handleBlockToggle(profileUser)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50 ${
                      isOtherBlocked
                        ? 'bg-gray-900 hover:bg-black text-white border-gray-900'
                        : 'bg-red-600 hover:bg-red-700 text-white border-red-600'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>{isOtherBlocked ? (t.unblockUser || 'Unblock') : (t.blockUser || 'Block')}</span>
                  </button>
                </div>
              </div>

              <div className="p-3 border-t border-gray-200 bg-gray-50 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowOtherUserSettingsModal(false)}
                  className="px-4 py-2 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

        {currentView === 'chat' && currentUser && (
            <DirectChatView 
                currentUser={currentUser} 
                targetUser={chatTargetUser}
                allUsers={allUsers}
                onNavigate={navigate}
                onUpdateCurrentUser={(updated) => {
                  setCurrentUser(prev => prev ? { ...prev, ...updated } : null);
                }}
                onViewProfile={(u) => {
                  setProfileUser(u);
                  setProfileTab('auctions');
                  setCurrentView('profile');
                }}
                onOpenDealById={(dealId) => { void handleOpenDealById(dealId); }}
                onDealUpdated={handleDealUpdated}
            />
        )}

        {currentView === 'chat' && !currentUser && (
            <div className="py-16 text-center max-w-md mx-auto px-4">
              <div className="bg-white border border-gray-200 rounded-lg p-8 shadow-xs">
                <div className="w-12 h-12 bg-gray-100 border border-gray-200 text-gray-700 rounded-lg flex items-center justify-center mx-auto mb-4">
                  <MessageCircle className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-bold text-gray-900 mb-2">Sign in to start messaging</h2>
                <p className="text-xs text-gray-500 mb-6">Chat with car sellers and bidders, and send voice notes securely.</p>
                <button type="button" onClick={() => setCurrentView('auth')} className="px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-xs transition-colors cursor-pointer">
                  Sign In / Register
                </button>
              </div>
            </div>
        )}

        {currentView === 'notifications' && currentUser && (
          <NotificationCenterView
            currentUser={currentUser}
            liveNotifications={notifications}
            onBack={() => navigate('home')}
            onOpenNotification={handleOpenNotification}
            onShowToast={showToast}
            onRefreshNotifications={() => refreshNotifications(currentUser.id)}
          />
        )}

        {currentView === 'notifications' && !currentUser && (
          <div className="py-16 text-center max-w-md mx-auto px-4">
            <div className="bg-white border border-gray-200 rounded-2xl p-8 shadow-xs">
              <div className="w-12 h-12 bg-gray-100 border border-gray-200 text-gray-700 rounded-xl flex items-center justify-center mx-auto mb-4">
                <Bell className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-bold text-gray-900 mb-2">Sign in to view notifications</h2>
              <p className="text-xs text-gray-500 mb-6">Track live bids, outbid alerts, deal updates, wallet activity, and announcements.</p>
              <button type="button" onClick={() => setCurrentView('auth')} className="px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-xs transition-colors cursor-pointer">
                Sign In / Register
              </button>
            </div>
          </div>
        )}

        {currentView === 'support' && (
            <HelpSupport currentUser={currentUser} onNavigate={navigate} />
        )}

        {currentView === 'admin' && (
            <AdminPanel currentUser={currentUser} onNavigate={navigate} onSelectVehicle={handleVehicleClick} />
        )}
      </main>

      {currentView !== 'settings' && currentView !== 'chat' && (
        <footer className="bg-white border-t border-gray-200 mt-12">
          <div className="max-w-7xl mx-auto px-6 py-10 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-8">
            <div>
              <span className="text-xl font-bold text-gray-900 tracking-tight">Auto<span className="text-red-600">Bid</span></span>
              <p className="mt-3 text-xs text-slate-500 leading-relaxed">{t.footerAboutText}</p>
              <div className="mt-4 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => openInfoPage('contact')}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Headphones className="w-3.5 h-3.5" />
                  <span>Contact AutoBid Support</span>
                </button>
              </div>
            </div>
            <div>
              <h4 className="font-semibold text-slate-900 mb-4 uppercase text-xs tracking-wider">{t.auctions}</h4>
              <ul className="space-y-2.5 text-xs text-slate-600 font-medium">
                <li>
                  <button
                    type="button"
                    onClick={handleTodaysAuctions}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Gavel className="w-3.5 h-3.5 text-red-600" />
                    <span>{t.todaysAuctions}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={handleJoinAuction}
                    className="hover:text-red-700 transition-colors text-left flex items-center gap-2 font-semibold text-red-600 cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{t.joinAuction}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={handleAuctionCalendar}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Calendar className="w-3.5 h-3.5 text-gray-500" />
                    <span>{t.auctionCalendar}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setAuctionFilter('for_sale');
                      if (currentView !== 'home') setCurrentView('home');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Tag className="w-3.5 h-3.5 text-gray-500" />
                    <span>Direct Buy Vehicles</span>
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold text-gray-900 mb-4 uppercase text-xs tracking-wider">Help & Support</h4>
              <ul className="space-y-2.5 text-xs text-gray-600 font-medium">
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('help_center')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Building2 className="w-3.5 h-3.5 text-gray-500" />
                    <span>{t.helpCenter}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('faq')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-gray-500" />
                    <span>FAQ's</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('help')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Lightbulb className="w-3.5 h-3.5 text-gray-500" />
                    <span>Help & Guides</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('contact')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5 text-gray-500" />
                    <span>{t.contactUs}</span>
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold text-gray-900 mb-4 uppercase text-xs tracking-wider">Legal & Trust</h4>
              <ul className="space-y-2.5 text-xs text-gray-600 font-medium">
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('terms')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-gray-500" />
                    <span>Legal Agreement & Terms</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('privacy')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-gray-500" />
                    <span>Privacy Policy</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openInfoPage('cookies')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Cookie className="w-3.5 h-3.5 text-gray-500" />
                    <span>Cookie Policy & Auto-Recovery</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setShowVerificationModal(true)}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-gray-500" />
                    <span>Identity Verification</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => navigate('wallet')}
                    className="hover:text-red-600 transition-colors text-left flex items-center gap-2 cursor-pointer"
                  >
                    <Coins className="w-3.5 h-3.5 text-gray-500" />
                    <span>Escrow & Deposits</span>
                  </button>
                </li>
              </ul>
            </div>
          </div>
          <div className="max-w-7xl mx-auto px-6 py-5 border-t border-gray-200 flex flex-col md:flex-row items-center justify-between gap-4 text-xs text-gray-500">
            <div>
              {t.footerRights}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4 text-gray-500">
              <button type="button" onClick={() => openInfoPage('terms')} className="hover:text-red-600 transition-colors cursor-pointer">Terms & Conditions</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('privacy')} className="hover:text-red-600 transition-colors cursor-pointer">Privacy Policy</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('cookies')} className="hover:text-red-600 transition-colors cursor-pointer">Cookie Policy</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('help_center')} className="hover:text-red-600 transition-colors cursor-pointer">Help Centre</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('faq')} className="hover:text-red-600 transition-colors cursor-pointer">FAQ's</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('help')} className="hover:text-red-600 transition-colors cursor-pointer">Help</button>
              <span>•</span>
              <button type="button" onClick={() => openInfoPage('contact')} className="hover:text-red-600 transition-colors cursor-pointer">Contact Us</button>
            </div>
          </div>
        </footer>
      )}

      {currentView === 'deleted' && (
         <div className="flex flex-col items-center justify-center min-h-screen p-4 bg-gray-50 z-50 fixed inset-0">
             <div className="bg-white border border-gray-200 p-6 sm:p-8 rounded-lg shadow-xs max-w-md w-full text-center">
                 <div className="w-12 h-12 bg-red-50 text-red-600 border border-red-200 rounded-lg flex items-center justify-center mx-auto mb-4">
                    <AlertTriangle className="w-6 h-6" />
                 </div>
                 <h2 className="text-xl font-bold text-gray-900 mb-2">Account Suspended</h2>
                 <p className="text-sm text-gray-600 mb-6">
                    Your account has been {currentUser.suspensionStatus === 'permanent' ? 'permanently' : 'temporarily'} suspended by an administrator.
                 </p>
                 <div className="text-left mb-4">
                   <label className="block text-xs font-semibold text-gray-700 mb-1.5">Appeal Reason</label>
                   <textarea
                     rows={3}
                     value={appealReason}
                     onChange={(e) => setAppealReason(e.target.value)}
                     placeholder="Explain why your account should be reviewed or recovered..."
                     className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs text-gray-800 focus:outline-none focus:ring-1 focus:ring-red-600 focus:border-red-600"
                   />
                 </div>
                 <button 
                    type="button"
                    disabled={isSubmittingAppeal}
                    onClick={async () => {
                       const reason = appealReason.trim();
                       if (!reason) {
                         showToast("Please enter a reason for your appeal.", 'error', { skipPersist: true });
                         return;
                       }
                       setIsSubmittingAppeal(true);
                       try {
                          await setDoc(doc(collection(db, 'appeals')), {
                             userId: currentUser.id,
                             reason,
                             status: 'pending',
                             createdAt: Date.now()
                          });
                          setAppealReason('');
                          showToast("Your appeal has been submitted. An admin will review it shortly.", 'success', { skipPersist: true });
                       } catch (err: any) {
                          showToast("Error submitting appeal: " + err.message, 'error', { skipPersist: true });
                       } finally {
                          setIsSubmittingAppeal(false);
                       }
                    }}
                    className="w-full bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold py-2.5 text-xs rounded-lg mb-2.5 transition-colors cursor-pointer"
                 >
                    {isSubmittingAppeal ? 'Submitting Appeal...' : 'Submit Appeal'}
                 </button>
                 <button 
                    type="button"
                    onClick={handleLogout}
                    className="w-full text-gray-700 hover:bg-gray-100 border border-gray-200 font-semibold py-2.5 text-xs rounded-lg transition-colors cursor-pointer"
                 >
                    Sign Out
                 </button>
             </div>
         </div>
      )}
      
      {/* Global Identity Verification Modal */}
      {showVerificationModal && currentUser && (
        <IdentityVerificationModal
          currentUser={currentUser}
          isOpen={true}
          onClose={() => setShowVerificationModal(false)}
          onVerificationSubmitted={() => {
            setShowVerificationModal(false);
            showToast("Verification request submitted! Once approved, your bidding and selling privileges will be active.", 'success', { skipPersist: true });
          }}
        />
      )}

      {/* Deal Assurance Fee Popup */}
      {currentUser && feePopupDeal && (
        <DealAssuranceFeePopup
          deal={feePopupDeal}
          currentUser={currentUser}
          onClose={() => setFeePopupDeal(null)}
          onPayFee={handlePayDealFee}
          onNavigateWallet={() => navigate('wallet')}
          onOpenDeal={(d) => {
            setFeePopupDeal(null);
            setActiveWorkspaceDeal(d);
          }}
          isPaying={payingDealId === feePopupDeal.id}
        />
      )}

      {/* Deal Assurance Workspace Modal */}
      {currentUser && activeWorkspaceDeal && (
        <DealWorkspaceModal
          deal={activeWorkspaceDeal}
          currentUser={currentUser}
          onClose={() => setActiveWorkspaceDeal(null)}
          onDealUpdated={handleDealUpdated}
          onUpdateCurrentUser={(patch) => setCurrentUser((prev) => (prev ? { ...prev, ...patch } : prev))}
          onNavigateWallet={() => navigate('wallet')}
        />
      )}

      {currentView !== 'deleted' && !showVerificationModal && (
        <BottomNav 
          onNavigate={navigate} 
          hasStockAccess={hasStockAccess}
          unreadChatCount={unreadChatCount}
          walletBalance={currentUser?.deposits}
          userAvatarUrl={currentUser?.avatarUrl}
          t={t}
          activePage={
            currentView === 'wallet'
              ? 'wallet'
              : (currentView === 'settings' 
                ? (settingsSection === 'WALLET' ? 'wallet' : 'settings') 
                : currentView)
          } 
        />
      )}

      {/* Floating Cookie Consent & Auto-Recovery Banner */}
      <CookieConsentBanner onOpenPolicy={() => openInfoPage('cookies')} />

      {/* Bottom-right round AI Help button */}
      {currentView !== 'deleted' && (
        <button
          type="button"
          onClick={() => setIsAiSupportOpen(true)}
          className="fixed bottom-24 end-4 md:bottom-5 md:end-6 z-40 w-12 h-12 rounded-full bg-red-600 hover:bg-red-700 text-white shadow-sm flex items-center justify-center transition-colors cursor-pointer"
          title="Open AutoBid AI Help"
          aria-label="Open AutoBid AI Help"
        >
          <MessageCircle className="w-5 h-5" />
        </button>
      )}

      {/* Autonomous Groq AI Support & Escalation Drawer */}
      <AiSupportDrawer
        isOpen={isAiSupportOpen}
        onClose={() => setIsAiSupportOpen(false)}
        currentUser={currentUser}
        onNavigate={navigate}
        onSelectVehicle={(vehicle) => {
          setSelectedVehicle(vehicle);
          navigate('detail');
        }}
        onListVehicle={handleListVehicle}
      />
    </div>
  );
};