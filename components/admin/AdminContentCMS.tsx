import React, { useState, useEffect } from 'react';
import {
  Megaphone,
  Image as ImageIcon,
  Layers,
  Plus,
  RefreshCw,
  Pencil,
  Trash2,
  Pause,
  Rocket,
  CheckCircle2,
  AlertTriangle,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Eye,
  Settings,
  Save,
  Loader2,
  Sparkles,
  Upload,
  Link2
} from 'lucide-react';
import { db, doc, setDoc, deleteDoc, updateDoc } from '../../firebase';
import { ContentBanner, CarouselSlide, User } from '../../types';
import { logAdminAction } from './adminAuditHelper';
import { authFetch } from '../../utils/apiClient';
import {
  ADMIN_PAGE_SIZE,
  fetchCollectionPage,
  fetchSingleAdminDoc,
  mergeUniqueById,
  getAdminCollectionCache,
  setAdminCollectionCache,
  updateAdminCollectionCacheItems,
  clearAdminCollectionCache,
  setAdminDocCache,
} from '../../utils/adminPagination';
import { compressImage } from '../../utils/imageCompression';
import { uploadDataUrlToStorage } from '../../utils/storageUpload';
import heroLiveAuctionImg from '../../src/assets/images/hero_live_auction_1795104025138.jpg';
import heroSellVehicleImg from '../../src/assets/images/hero_sell_vehicle_1795104024672.jpg';
import heroMarketIntelImg from '../../src/assets/images/hero_market_intel_1795104024336.jpg';

const normalizeBannerImageUrl = (raw?: string): string => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }
  return `https://${trimmed}`;
};

interface AdminContentCMSProps {
  currentUser: User;
}

export const AdminContentCMS: React.FC<AdminContentCMSProps> = ({ currentUser }) => {
  const initialCache = getAdminCollectionCache<ContentBanner>('admin_content_banners');
  const [banners, setBanners] = useState<ContentBanner[]>(() => initialCache?.items || []);
  const [isLoading, setIsLoading] = useState<boolean>(() => !initialCache);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [hasMoreBanners, setHasMoreBanners] = useState<boolean>(() => initialCache?.hasMore ?? false);
  const lastDocRef = React.useRef<any>(initialCache?.lastDoc ?? null);
  const orderByRef = React.useRef<boolean>(initialCache?.usedOrderBy ?? true);
  const [announcement, setAnnouncement] = useState({ text: 'Mega Auto Auction Live: Zero Listing Fees This Weekend!', active: true });
  const [isSavingAnnouncement, setIsSavingAnnouncement] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [actionSuccessMsg, setActionSuccessMsg] = useState<string | null>(null);
  const [actionErrorMsg, setActionErrorMsg] = useState<string | null>(null);
  const [confirmDeleteBannerId, setConfirmDeleteBannerId] = useState<string | null>(null);
  const [confirmRemoveSlideIdx, setConfirmRemoveSlideIdx] = useState<number | null>(null);

  const [editingBanner, setEditingBanner] = useState<ContentBanner | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState<boolean>(false);
  const [editSlidePreviewIndex, setEditSlidePreviewIndex] = useState<number>(0);
  const [editActiveTab, setEditActiveTab] = useState<'slides' | 'banner'>('slides');
  const [showPresetPickerForSlide, setShowPresetPickerForSlide] = useState<number | null>(null);

  const [isCreatingBanner, setIsCreatingBanner] = useState<boolean>(false);
  const [isUploadingNewImage, setIsUploadingNewImage] = useState<boolean>(false);
  const [newBannerImageError, setNewBannerImageError] = useState<boolean>(false);
  const [uploadingSlideIdx, setUploadingSlideIdx] = useState<number | null>(null);
  const [slideImageErrors, setSlideImageErrors] = useState<Record<number, boolean>>({});

  const [activeSlideMap, setActiveSlideMap] = useState<Record<string, number>>({});

  const [newBanner, setNewBanner] = useState<{
    title: string;
    subtitle: string;
    imageUrl: string;
    targetUrl: string;
    badge: string;
    ctaText: string;
    position: 'hero' | 'top_bar' | 'footer' | 'popup';
    isActive: boolean;
    isCarousel: boolean;
    slides: CarouselSlide[];
  }>({
    title: '',
    subtitle: '',
    imageUrl: '',
    targetUrl: '/auctions',
    badge: 'FEATURED',
    ctaText: 'Explore Auctions',
    position: 'hero',
    isActive: true,
    isCarousel: false,
    slides: []
  });

  const loadBannersPage = async (reset = false, options?: { forceRefresh?: boolean }) => {
    if (reset && !options?.forceRefresh) {
      const cached = getAdminCollectionCache<ContentBanner>('admin_content_banners');
      if (cached) {
        setBanners(cached.items);
        lastDocRef.current = cached.lastDoc;
        setHasMoreBanners(cached.hasMore);
        orderByRef.current = cached.usedOrderBy;
        setIsLoading(false);
        return;
      }
    }

    if (reset) {
      setIsLoading(true);
      if (options?.forceRefresh) {
        clearAdminCollectionCache('admin_content_banners');
      }
      lastDocRef.current = null;
      orderByRef.current = true;
    } else {
      if (!hasMoreBanners || isLoadingMore) return;
      setIsLoadingMore(true);
    }

    try {
      const page = await fetchCollectionPage<ContentBanner>('content_banners', {
        orderByField: 'createdAt',
        orderDirection: 'desc',
        pageSize: ADMIN_PAGE_SIZE,
        cursor: reset ? null : lastDocRef.current,
        canOrderBy: reset ? true : orderByRef.current,
      });

      orderByRef.current = page.usedOrderBy;
      lastDocRef.current = page.lastDoc;
      setHasMoreBanners(page.hasMore);

      const nextList = reset
        ? [...page.items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        : mergeUniqueById(banners, page.items).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      setBanners(nextList);
      setAdminCollectionCache('admin_content_banners', {
        items: nextList,
        lastDoc: page.lastDoc,
        hasMore: page.hasMore,
        usedOrderBy: page.usedOrderBy,
        loadedAt: Date.now(),
      });
    } catch (err) {
      console.warn('Firestore banners load failed, falling back to API:', err);
      if (reset) {
        try {
          const res = await authFetch('/api/banners');
          if (res.ok) {
            const data = await res.json();
            if (data.success && Array.isArray(data.banners)) {
              const sorted = [...(data.banners as ContentBanner[])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
              setBanners(sorted);
              setHasMoreBanners(false);
              setAdminCollectionCache('admin_content_banners', {
                items: sorted,
                lastDoc: null,
                hasMore: false,
                usedOrderBy: false,
                loadedAt: Date.now(),
              });
            }
          }
        } catch (apiErr) {
          console.warn('Failed to fetch banners from API:', apiErr);
        }
      }
    } finally {
      setIsLoading(false);
      setIsLoadingMore(false);
    }
  };

  const loadAnnouncement = async (forceRefresh = false) => {
    try {
      const res = await fetchSingleAdminDoc<{ text?: string; active?: boolean }>('settings', 'announcement', { forceRefresh });
      if (res.exists && res.data) {
        setAnnouncement({ text: res.data.text || '', active: res.data.active ?? true });
      }
    } catch {
      // keep existing announcement fallback
    }
  };

  const handleRefreshAll = async () => {
    await Promise.all([
      loadBannersPage(true, { forceRefresh: true }),
      loadAnnouncement(true),
    ]);
  };

  useEffect(() => {
    void loadBannersPage(true);
    void loadAnnouncement(false);
  }, []);

  const showError = (msg: string) => {
    setActionErrorMsg(msg);
    setTimeout(() => setActionErrorMsg(null), 4000);
  };

  const handleSaveAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingAnnouncement(true);
    try {
      const payload = {
        text: announcement.text,
        active: announcement.active,
        updatedAt: Date.now(),
        updatedBy: currentUser.email
      };
      await setDoc(doc(db, 'settings', 'announcement'), payload);
      setAdminDocCache('settings/announcement', payload, true);
      await logAdminAction(currentUser, 'UPDATE_ANNOUNCEMENT_BAR', 'settings', 'announcement', `Set announcement text: ${announcement.text.slice(0, 30)}... active=${announcement.active}`);
      setActionSuccessMsg('Global announcement bar updated live.');
      setTimeout(() => setActionSuccessMsg(null), 3500);
    } catch (err: any) {
      showError('Failed to update announcement: ' + err.message);
    } finally {
      setIsSavingAnnouncement(false);
    }
  };

  const handleToggleBanner = async (banner: ContentBanner) => {
    const nextState = !banner.isActive;
    const updated = { ...banner, isActive: nextState };
    setBanners(prev => prev.map(b => b.id === banner.id ? updated : b));
    updateAdminCollectionCacheItems<ContentBanner>('admin_content_banners', prev =>
      prev.map(b => b.id === banner.id ? updated : b)
    );

    try {
      await authFetch('/api/banners/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: banner.id, isActive: nextState })
      });

      try {
        await updateDoc(doc(db, 'content_banners', banner.id), {
          isActive: nextState
        });
      } catch {}

      await logAdminAction(
        currentUser,
        'TOGGLE_BANNER',
        'content_banners',
        banner.id,
        `Set isActive=${nextState} for "${banner.title}"`
      );

      setActionSuccessMsg(`Banner "${banner.title}" ${nextState ? 'published live' : 'deactivated'}.`);
      setTimeout(() => setActionSuccessMsg(null), 3500);
    } catch (err: any) {
      showError('Failed to toggle banner: ' + err.message);
      void loadBannersPage(true, { forceRefresh: true });
    }
  };

  const handleDeleteBanner = async (banner: ContentBanner) => {
    if (confirmDeleteBannerId !== banner.id) {
      setConfirmDeleteBannerId(banner.id);
      return;
    }
    setConfirmDeleteBannerId(null);

    setBanners(prev => prev.filter(b => b.id !== banner.id));
    updateAdminCollectionCacheItems<ContentBanner>('admin_content_banners', prev =>
      prev.filter(b => b.id !== banner.id)
    );

    try {
      await authFetch(`/api/banners/${banner.id}`, {
        method: 'DELETE'
      });

      try {
        await deleteDoc(doc(db, 'content_banners', banner.id));
      } catch (err) {
        console.warn('Firestore deleteDoc fallback:', err);
      }

      await logAdminAction(
        currentUser,
        'DELETE_BANNER',
        'content_banners',
        banner.id,
        `Deleted banner "${banner.title}"`
      );

      setActionSuccessMsg(`Banner "${banner.title}" deleted permanently.`);
      setTimeout(() => setActionSuccessMsg(null), 3500);
    } catch (err: any) {
      showError('Failed to delete banner: ' + err.message);
      void loadBannersPage(true, { forceRefresh: true });
    }
  };

  const CAROUSEL_PRESETS = [
    {
      name: 'Supercar Drops',
      badge: 'LIVE AUCTIONS DAILY',
      title: 'Auksion Premier Live Auctions',
      subtitle: 'Bid on authenticated luxury supercars, verified salvage exotics, and daily drivers with real-time transparent bidding.',
      imageUrl: heroLiveAuctionImg,
      targetUrl: '/auctions',
      ctaText: 'Explore Live Auctions'
    },
    {
      name: 'Zero Seller Fees',
      badge: 'SPECIAL PROMOTION',
      title: 'Zero Seller Listing Fees This Weekend',
      subtitle: 'List your sports car or trade vehicle with instant RC verification, professional HD video inspections, and verified buyer reach.',
      imageUrl: heroSellVehicleImg,
      targetUrl: '/sell',
      ctaText: 'List Your Vehicle Free'
    },
    {
      name: 'AI Stock Intel',
      badge: 'STOCK INSIGHTS',
      title: 'Unlock Stock Insights Analytics',
      subtitle: 'Gain algorithmic valuation predictions, historical bid velocity data, and market resale margins before placing your bids.',
      imageUrl: heroMarketIntelImg,
      targetUrl: '/wallet',
      ctaText: 'Unlock Analytics Intel'
    },
    {
      name: 'Salvage Exotics',
      badge: 'SALVAGE & RESTO',
      title: 'High Margin Salvage & Builder Exotics',
      subtitle: 'Access clean-title repairable vehicles and track platforms with transparent damage disclosures and comprehensive damage reports.',
      imageUrl: heroLiveAuctionImg,
      targetUrl: '/auctions',
      ctaText: 'Browse Salvage Drops'
    },
    {
      name: 'Collector Vault',
      badge: 'COLLECTOR VAULT',
      title: 'Vintage & Heritage Classic Collectibles',
      subtitle: 'Curated investment-grade classics with documented provenance, verified odometer records, and dedicated concierge transport.',
      imageUrl: heroMarketIntelImg,
      targetUrl: '/auctions',
      ctaText: 'Enter Collector Vault'
    },
    {
      name: 'Electric Fleet',
      badge: 'EV FLEET',
      title: 'Next-Gen Performance Electric Fleet',
      subtitle: 'Certified battery state-of-health diagnostics, dual-motor performance trims, and instant pre-approval financing options.',
      imageUrl: heroSellVehicleImg,
      targetUrl: '/inventory',
      ctaText: 'View Electric Fleet'
    }
  ];

  const TARGET_LINK_PRESETS = [
    { label: 'Auctions Marketplace', path: '/auctions' },
    { label: 'Sell / List Car', path: '/sell' },
    { label: 'Wallet & Stock Intel', path: '/wallet' },
    { label: 'Vehicle Inventory', path: '/inventory' },
    { label: 'User Profile', path: '/profile' }
  ];

  const BADGE_PRESETS = [
    'LIVE AUCTIONS DAILY',
    'SPECIAL PROMOTION',
    'STOCK INSIGHTS',
    'SALVAGE & RESTO',
    'COLLECTOR VAULT',
    'EV FLEET',
    'ANNOUNCEMENT'
  ];

  const handleOpenEditModal = (banner: ContentBanner) => {
    const initialSlides: CarouselSlide[] = (banner.slides && banner.slides.length > 0)
      ? JSON.parse(JSON.stringify(banner.slides))
      : [
          {
            id: `slide_1`,
            title: banner.title || 'Auksion Premier Live Auctions',
            subtitle: banner.subtitle || '',
            imageUrl: banner.imageUrl || heroLiveAuctionImg,
            targetUrl: banner.targetUrl || '/auctions',
            badge: banner.badge || 'FEATURED',
            ctaText: banner.ctaText || 'Learn More'
          }
        ];

    setEditingBanner({
      ...banner,
      isCarousel: banner.isCarousel ?? (initialSlides.length > 1),
      slides: initialSlides
    });
    setEditSlidePreviewIndex(0);
    setEditActiveTab('slides');
    setShowPresetPickerForSlide(null);
    setConfirmRemoveSlideIdx(null);
    setSlideImageErrors({});
  };

  const handleAddSlide = () => {
    if (!editingBanner) return;
    const currentSlides = editingBanner.slides || [];
    const presetIndex = currentSlides.length % CAROUSEL_PRESETS.length;
    const preset = CAROUSEL_PRESETS[presetIndex];

    const newSlide: CarouselSlide = {
      id: `slide_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      title: `${preset.title} #${currentSlides.length + 1}`,
      subtitle: preset.subtitle,
      imageUrl: preset.imageUrl,
      targetUrl: preset.targetUrl,
      badge: preset.badge,
      ctaText: preset.ctaText
    };

    const nextSlides = [...currentSlides, newSlide];
    setEditingBanner({
      ...editingBanner,
      isCarousel: true,
      slides: nextSlides
    });
    setEditSlidePreviewIndex(nextSlides.length - 1);
  };

  const handleRemoveSlide = (slideIndex: number) => {
    if (!editingBanner) return;
    const currentSlides = editingBanner.slides || [];
    if (currentSlides.length <= 1) {
      showError('A carousel must contain at least one slide.');
      return;
    }

    if (confirmRemoveSlideIdx !== slideIndex) {
      setConfirmRemoveSlideIdx(slideIndex);
      return;
    }
    setConfirmRemoveSlideIdx(null);

    const nextSlides = currentSlides.filter((_, idx) => idx !== slideIndex);
    setEditingBanner({
      ...editingBanner,
      slides: nextSlides
    });
    setEditSlidePreviewIndex(prev => Math.min(prev, nextSlides.length - 1));
  };

  const handleMoveSlide = (slideIndex: number, direction: 'up' | 'down') => {
    if (!editingBanner) return;
    const currentSlides = [...(editingBanner.slides || [])];
    const targetIndex = direction === 'up' ? slideIndex - 1 : slideIndex + 1;
    if (targetIndex < 0 || targetIndex >= currentSlides.length) return;

    const temp = currentSlides[slideIndex];
    currentSlides[slideIndex] = currentSlides[targetIndex];
    currentSlides[targetIndex] = temp;

    setEditingBanner({
      ...editingBanner,
      slides: currentSlides
    });
    setEditSlidePreviewIndex(targetIndex);
  };

  const handleUpdateSlideField = (slideIndex: number, field: keyof CarouselSlide, value: string) => {
    if (!editingBanner) return;
    const currentSlides = [...(editingBanner.slides || [])];
    if (!currentSlides[slideIndex]) return;

    currentSlides[slideIndex] = {
      ...currentSlides[slideIndex],
      [field]: value
    };

    const updatedBanner: ContentBanner = {
      ...editingBanner,
      slides: currentSlides
    };

    if (slideIndex === 0) {
      if (field === 'imageUrl') updatedBanner.imageUrl = value;
      if (field === 'targetUrl') updatedBanner.targetUrl = value;
    }

    if (field === 'imageUrl') {
      setSlideImageErrors(prev => ({ ...prev, [slideIndex]: false }));
    }

    setEditingBanner(updatedBanner);
  };

  const handleUploadNewBannerPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showError('Please select a valid image file (PNG, JPG, WebP).');
      return;
    }

    setIsUploadingNewImage(true);
    try {
      const compressed = await compressImage(file, 1400, 720, 0.78);
      const uploadedUrl = await uploadDataUrlToStorage(
        compressed.url,
        'banners',
        `banner_${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
      );
      setNewBannerImageError(false);
      setNewBanner(prev => ({ ...prev, imageUrl: uploadedUrl }));
    } catch (err: any) {
      showError(err?.message || 'Failed to upload banner photo.');
    } finally {
      setIsUploadingNewImage(false);
    }
  };

  const handleUploadSlidePhoto = async (slideIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editingBanner) return;
    if (!file.type.startsWith('image/')) {
      showError('Please select a valid image file (PNG, JPG, WebP).');
      return;
    }

    setUploadingSlideIdx(slideIndex);
    try {
      const compressed = await compressImage(file, 1400, 720, 0.78);
      const uploadedUrl = await uploadDataUrlToStorage(
        compressed.url,
        'banners',
        `slide_${slideIndex + 1}_${Date.now()}`
      );
      handleUpdateSlideField(slideIndex, 'imageUrl', uploadedUrl);
      setEditSlidePreviewIndex(slideIndex);
    } catch (err: any) {
      showError(err?.message || 'Failed to upload slide photo.');
    } finally {
      setUploadingSlideIdx(null);
    }
  };

  const handleApplyPresetToSlide = (slideIndex: number, preset: typeof CAROUSEL_PRESETS[0]) => {
    if (!editingBanner) return;
    const currentSlides = [...(editingBanner.slides || [])];
    if (!currentSlides[slideIndex]) return;

    currentSlides[slideIndex] = {
      ...currentSlides[slideIndex],
      title: preset.title,
      subtitle: preset.subtitle,
      imageUrl: preset.imageUrl,
      targetUrl: preset.targetUrl,
      badge: preset.badge,
      ctaText: preset.ctaText
    };

    const updatedBanner: ContentBanner = {
      ...editingBanner,
      slides: currentSlides
    };
    if (slideIndex === 0) {
      updatedBanner.imageUrl = preset.imageUrl;
      updatedBanner.targetUrl = preset.targetUrl;
    }

    setSlideImageErrors(prev => ({ ...prev, [slideIndex]: false }));
    setEditingBanner(updatedBanner);
    setShowPresetPickerForSlide(null);
  };

  const handleSaveEditedBanner = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!editingBanner) return;

    setIsSavingEdit(true);
    try {
      const normalizedSlides = (editingBanner.slides || []).map((s, idx) => ({
        ...s,
        imageUrl: normalizeBannerImageUrl(s.imageUrl) || heroLiveAuctionImg,
        targetUrl: (s.targetUrl || '').trim() || '/auctions',
        id: s.id || `slide_${idx + 1}`
      }));

      const primaryImageUrl = normalizedSlides[0]?.imageUrl || normalizeBannerImageUrl(editingBanner.imageUrl) || heroLiveAuctionImg;
      const bannerToSave: ContentBanner = {
        ...editingBanner,
        title: editingBanner.title.trim() || 'Promotional Banner',
        subtitle: editingBanner.subtitle?.trim() || '',
        imageUrl: primaryImageUrl,
        targetUrl: normalizedSlides[0]?.targetUrl || editingBanner.targetUrl?.trim() || '/auctions',
        slides: normalizedSlides,
        updatedAt: Date.now()
      };

      setBanners(prev => prev.map(b => b.id === bannerToSave.id ? bannerToSave : b));
      updateAdminCollectionCacheItems<ContentBanner>('admin_content_banners', prev =>
        prev.map(b => b.id === bannerToSave.id ? bannerToSave : b)
      );

      const res = await authFetch('/api/banners/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ banner: bannerToSave })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Server returned HTTP ${res.status}`);
      }

      try {
        await setDoc(doc(db, 'content_banners', bannerToSave.id), bannerToSave);
      } catch (fErr) {
        console.warn('Firestore fallback on banner update:', fErr);
      }

      await logAdminAction(
        currentUser,
        'UPDATE_BANNER_SLIDES',
        'content_banners',
        bannerToSave.id,
        `Updated carousel banner "${bannerToSave.title}" with ${bannerToSave.slides?.length || 0} slides`
      );

      setActionSuccessMsg(`Banner "${bannerToSave.title}" updated successfully with ${bannerToSave.slides?.length || 0} slides.`);
      setTimeout(() => setActionSuccessMsg(null), 4000);
      setEditingBanner(null);
    } catch (err: any) {
      showError('Failed to save banner updates: ' + err.message);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleCreateBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBanner.title.trim() || isUploadingNewImage || isCreatingBanner) return;

    setIsCreatingBanner(true);
    const resolvedImage = normalizeBannerImageUrl(newBanner.imageUrl) || heroLiveAuctionImg;
    const resolvedTarget = newBanner.targetUrl.trim() || '/auctions';
    const bannerToSave: ContentBanner = {
      id: `banner_${Date.now()}`,
      title: newBanner.title.trim(),
      subtitle: newBanner.subtitle.trim(),
      imageUrl: resolvedImage,
      targetUrl: resolvedTarget,
      badge: newBanner.badge.trim() || 'FEATURED',
      ctaText: newBanner.ctaText.trim() || 'Explore Auctions',
      position: newBanner.position,
      isActive: newBanner.isActive,
      createdAt: Date.now(),
      isCarousel: newBanner.isCarousel,
      slides: newBanner.slides,
      publishedBy: currentUser.email
    };

    setBanners(prev => [bannerToSave, ...prev]);
    updateAdminCollectionCacheItems<ContentBanner>('admin_content_banners', prev => [bannerToSave, ...prev]);

    try {
      const res = await authFetch('/api/banners/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ banner: bannerToSave })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Server returned HTTP ${res.status}`);
      }

      try {
        await setDoc(doc(db, 'content_banners', bannerToSave.id), bannerToSave);
      } catch {}

      await logAdminAction(
        currentUser,
        'CREATE_BANNER',
        'content_banners',
        bannerToSave.id,
        `Created ${bannerToSave.position} banner: "${bannerToSave.title}"`
      );

      setNewBanner({
        title: '',
        subtitle: '',
        imageUrl: '',
        targetUrl: '/auctions',
        badge: 'FEATURED',
        ctaText: 'Explore Auctions',
        position: 'hero',
        isActive: true,
        isCarousel: false,
        slides: []
      });
      setNewBannerImageError(false);
      setShowAddModal(false);

      setActionSuccessMsg(`Banner "${bannerToSave.title}" created successfully.`);
      setTimeout(() => setActionSuccessMsg(null), 3500);
    } catch (err: any) {
      showError('Failed to create banner: ' + err.message);
      void loadBannersPage(true, { forceRefresh: true });
    } finally {
      setIsCreatingBanner(false);
    }
  };

  return (
    <div className="space-y-6">
      {actionSuccessMsg && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccessMsg}</span>
          </span>
          <button type="button" onClick={() => setActionSuccessMsg(null)} className="text-emerald-700 hover:text-emerald-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionErrorMsg && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-red-800 text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{actionErrorMsg}</span>
          </span>
          <button type="button" onClick={() => setActionErrorMsg(null)} className="text-rose-700 hover:text-rose-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-lg border border-gray-200 shadow-xs">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Content Management (CMS)</h2>
          <p className="text-xs text-gray-500 mt-1">
            Manage marketing hero carousels, multi-slide banners, and global site announcements.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isLoading}
            className="px-3.5 py-2 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 font-medium text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh Banners
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-medium text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition"
          >
            <Plus className="w-4 h-4" />
            <span>Add Promotional Banner</span>
          </button>
        </div>
      </div>

      {/* Global Announcement Bar Editor */}
      <div className="bg-white p-5 rounded-lg border border-gray-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-gray-500" />
            <h3 className="font-semibold text-gray-900 text-sm">Global Top Announcement Bar</h3>
          </div>
          <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-gray-700">
            <input
              type="checkbox"
              checked={announcement.active}
              onChange={(e) => setAnnouncement(prev => ({ ...prev, active: e.target.checked }))}
              className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
            />
            Display Bar on Site
          </label>
        </div>

        <form onSubmit={handleSaveAnnouncement} className="space-y-3">
          <input
            type="text"
            value={announcement.text}
            onChange={(e) => setAnnouncement(prev => ({ ...prev, text: e.target.value }))}
            placeholder="e.g. Special Weekend Flash Auction: Verified Cars Ending Today!"
            className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-gray-900 outline-none"
            required
          />
          <div className="flex items-center justify-between text-xs text-gray-500 flex-wrap gap-2">
            <span>Preview: <span className="font-semibold text-gray-900">{announcement.text || 'No text set'}</span></span>
            <button
              type="submit"
              disabled={isSavingAnnouncement}
              className="px-4 py-1.5 bg-gray-900 hover:bg-black text-white font-medium rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isSavingAnnouncement ? 'Saving...' : 'Save & Publish Live'}
            </button>
          </div>
        </form>
      </div>

      {/* Banners Grid */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-gray-500" />
            <span>Marketing & Carousel Banners ({banners.length})</span>
          </h3>
          <span className="text-xs text-gray-500 tabular-nums">
            {banners.filter(b => b.isActive).length} Live · {banners.filter(b => !b.isActive).length} Inactive
          </span>
        </div>

        {isLoading ? (
          <div className="text-center py-12 bg-white rounded-lg border border-gray-200 text-gray-500">
            <Loader2 className="w-7 h-7 animate-spin mx-auto mb-2 text-gray-400" />
            <p className="text-xs font-medium text-gray-600">Loading Banners & Carousels...</p>
          </div>
        ) : banners.length === 0 ? (
          <div className="text-center py-12 bg-white rounded-lg border border-gray-200 text-gray-500">
            <ImageIcon className="w-8 h-8 text-gray-400 mx-auto mb-2" />
            <p className="font-semibold text-sm text-gray-900">No promotional banners in database</p>
            <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
              Click "Add Promotional Banner" or ask the AI Brain under Support to draft one.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {banners.map(banner => {
              const isCarousel = Boolean(banner.isCarousel && banner.slides && banner.slides.length > 0);
              const slides = banner.slides || [];
              const currentSlideIndex = activeSlideMap[banner.id] || 0;
              const currentSlide = isCarousel ? (slides[currentSlideIndex] || slides[0]) : null;
              const isConfirmingDelete = confirmDeleteBannerId === banner.id;

              return (
                <div key={banner.id} className="bg-white rounded-lg border border-gray-200 overflow-hidden shadow-xs flex flex-col justify-between group">
                  {isCarousel ? (
                    <div className="h-44 bg-gray-900 overflow-hidden relative">
                      <img
                        src={currentSlide?.imageUrl || banner.imageUrl || heroLiveAuctionImg}
                        alt={currentSlide?.title || banner.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          if (e.currentTarget.src !== heroLiveAuctionImg) {
                            e.currentTarget.src = heroLiveAuctionImg;
                          }
                        }}
                        className="w-full h-full object-cover object-center"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-3 flex flex-col justify-between text-white">
                        <div className="flex items-center justify-between">
                          <span className="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-black/70 text-white inline-flex items-center gap-1">
                            <Layers className="w-3 h-3" />
                            Carousel ({slides.length} Slides)
                          </span>
                          <span className={`px-2 py-0.5 rounded-lg text-[10px] font-medium ${
                            banner.isActive ? 'bg-emerald-600 text-white' : 'bg-gray-600 text-white'
                          }`}>
                            {banner.isActive ? 'Live' : 'Inactive'}
                          </span>
                        </div>
                        <div>
                          {currentSlide?.badge && (
                            <span className="text-[10px] font-semibold text-rose-400 uppercase tracking-wider block mb-0.5">
                              {currentSlide.badge}
                            </span>
                          )}
                          <h4 className="font-semibold text-xs text-white line-clamp-1">{currentSlide?.title || banner.title}</h4>
                          <span className="text-[11px] text-gray-300 font-mono block truncate">
                            Link: {currentSlide?.targetUrl || banner.targetUrl || '/auctions'}
                          </span>
                        </div>
                      </div>

                      {slides.length > 1 && (
                        <div className="absolute inset-y-0 inset-x-2 flex items-center justify-between pointer-events-none">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveSlideMap(prev => ({
                                ...prev,
                                [banner.id]: (currentSlideIndex - 1 + slides.length) % slides.length
                              }));
                            }}
                            className="pointer-events-auto w-7 h-7 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveSlideMap(prev => ({
                                ...prev,
                                [banner.id]: (currentSlideIndex + 1) % slides.length
                              }));
                            }}
                            className="pointer-events-auto w-7 h-7 rounded-full bg-black/60 hover:bg-black text-white flex items-center justify-center cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  ) : banner.imageUrl ? (
                    <div className="h-44 bg-gray-100 overflow-hidden relative">
                      <img
                        src={banner.imageUrl}
                        alt={banner.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          if (e.currentTarget.src !== heroLiveAuctionImg) {
                            e.currentTarget.src = heroLiveAuctionImg;
                          }
                        }}
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute top-2 left-2">
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-black/70 text-white uppercase">
                          {banner.position}
                        </span>
                      </div>
                      <span className={`absolute top-2 right-2 px-2 py-0.5 rounded-lg text-[10px] font-medium ${banner.isActive ? 'bg-emerald-600 text-white' : 'bg-gray-600 text-white'}`}>
                        {banner.isActive ? 'Live' : 'Inactive'}
                      </span>
                    </div>
                  ) : (
                    <div className="h-32 bg-gray-900 p-4 flex flex-col justify-between text-white">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-medium uppercase tracking-wider text-gray-300">{banner.position}</span>
                        <span className={`px-2 py-0.5 rounded-lg text-[10px] font-medium ${banner.isActive ? 'bg-emerald-600 text-white' : 'bg-gray-600 text-white'}`}>
                          {banner.isActive ? 'Live' : 'Inactive'}
                        </span>
                      </div>
                      <h4 className="font-semibold text-sm truncate">{banner.title}</h4>
                    </div>
                  )}

                  <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                    <div>
                      <h4 className="font-semibold text-gray-900 text-sm mb-1">{banner.title}</h4>
                      {banner.subtitle && (
                        <p className="text-xs text-gray-500 line-clamp-2 leading-relaxed">{banner.subtitle}</p>
                      )}

                      {isCarousel && slides.length > 0 && (
                        <div className="mt-2.5 p-2.5 bg-gray-50 rounded-lg border border-gray-200 space-y-1">
                          <span className="text-[11px] font-medium text-gray-500 block">
                            Carousel Slides ({slides.length}):
                          </span>
                          <div className="space-y-1">
                            {slides.map((s, idx) => (
                              <div key={idx} className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-gray-800 truncate max-w-[150px]">
                                  {idx + 1}. {s.title}
                                </span>
                                <span className="font-mono text-gray-600 text-[10px] bg-white px-1.5 py-0.5 rounded-lg border border-gray-200">
                                  {s.targetUrl || '/auctions'}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {!isCarousel && banner.targetUrl && (
                        <div className="text-[11px] text-gray-600 font-mono truncate mt-1.5">
                          Link: <span className="font-medium text-gray-900">{banner.targetUrl}</span>
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-gray-100 flex items-center justify-between text-xs gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(banner)}
                        className="px-3 py-1.5 rounded-lg font-medium transition cursor-pointer inline-flex items-center gap-1.5 bg-gray-100 text-gray-800 hover:bg-gray-200 border border-gray-200"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Slides</span>
                        {isCarousel && (
                          <span className="px-1.5 py-0.2 rounded-lg bg-white text-[10px] text-gray-800 font-semibold border border-gray-200 tabular-nums">
                            {slides.length}
                          </span>
                        )}
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleBanner(banner)}
                          className={`px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer inline-flex items-center gap-1 border ${
                            banner.isActive
                              ? 'bg-white text-gray-700 hover:bg-gray-50 border-gray-200'
                              : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border-emerald-200'
                          }`}
                        >
                          {banner.isActive ? <Pause className="w-3.5 h-3.5" /> : <Rocket className="w-3.5 h-3.5" />}
                          <span>{banner.isActive ? 'Deactivate' : 'Publish'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBanner(banner)}
                          className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors cursor-pointer border inline-flex items-center gap-1 ${
                            isConfirmingDelete
                              ? 'bg-red-600 text-white border-red-600'
                              : 'text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border-red-200'
                          }`}
                          title={isConfirmingDelete ? 'Click again to confirm delete' : 'Delete banner'}
                        >
                          {isConfirmingDelete ? 'Confirm' : <Trash2 className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {!isLoading && hasMoreBanners && (
          <div className="bg-white rounded-lg border border-gray-200 px-4 py-3 flex items-center justify-between">
            <span className="text-xs text-gray-500">Showing {banners.length} loaded banners</span>
            <button
              type="button"
              disabled={isLoadingMore}
              onClick={() => loadBannersPage(false)}
              className="px-4 py-1.5 bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {isLoadingMore ? 'Loading...' : `Load More (${ADMIN_PAGE_SIZE})`}
            </button>
          </div>
        )}
      </div>

      {/* Add Banner Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-lg max-w-xl w-full my-auto p-5 sm:p-6 space-y-4 shadow-lg border border-gray-200 max-h-[92vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-gray-200 pb-3">
              <div>
                <h3 className="font-semibold text-gray-900 text-base">Create Marketing Banner</h3>
                <p className="text-[11px] text-gray-500 mt-0.5">Upload a banner photo directly or link an image URL with live preview.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setNewBannerImageError(false);
                }}
                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateBanner} className="space-y-3.5 text-xs">
              {/* Live Banner Preview */}
              <div className="relative rounded-lg overflow-hidden h-36 sm:h-40 bg-gray-900 border border-gray-200">
                <img
                  src={newBannerImageError ? heroLiveAuctionImg : (normalizeBannerImageUrl(newBanner.imageUrl) || heroLiveAuctionImg)}
                  alt={newBanner.title || 'Banner preview'}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (newBanner.imageUrl.trim()) setNewBannerImageError(true);
                  }}
                  className="w-full h-full object-cover object-center"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/20 p-3.5 flex flex-col justify-between text-white">
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded-lg text-[10px] font-semibold uppercase tracking-wider bg-red-600 text-white">
                      {newBanner.badge || 'FEATURED'}
                    </span>
                    {newBanner.imageUrl.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          setNewBanner(prev => ({ ...prev, imageUrl: '' }));
                          setNewBannerImageError(false);
                        }}
                        className="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-black/65 hover:bg-black text-white border border-white/20 cursor-pointer"
                      >
                        Clear Photo
                      </button>
                    )}
                  </div>
                  <div>
                    <h4 className="font-semibold text-sm text-white line-clamp-1">
                      {newBanner.title || 'Banner Title Preview'}
                    </h4>
                    <p className="text-[11px] text-gray-200 line-clamp-1">
                      {newBanner.subtitle || 'Subtitle or promotional callout appears here'}
                    </p>
                  </div>
                </div>
              </div>

              {newBannerImageError && newBanner.imageUrl.trim() && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                  <span>This external image URL could not be loaded in preview. Upload a photo file or check that the link points directly to an image.</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Banner Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Festival Season Luxury Vehicle Clearance"
                  value={newBanner.title}
                  onChange={(e) => setNewBanner(prev => ({ ...prev, title: e.target.value }))}
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Subtitle / Callout Text</label>
                <input
                  type="text"
                  placeholder="e.g. Verified Luxury Cars Starting With Zero Reserve"
                  value={newBanner.subtitle}
                  onChange={(e) => setNewBanner(prev => ({ ...prev, subtitle: e.target.value }))}
                  className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                />
              </div>

              {/* Photo Upload or Image URL Linking */}
              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-medium text-gray-800 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-gray-600" />
                    <span>Banner Photo (Upload or Link URL)</span>
                  </label>
                  <label className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 border transition ${
                    isUploadingNewImage
                      ? 'bg-gray-200 text-gray-500 border-gray-300 cursor-wait'
                      : 'bg-gray-900 hover:bg-black text-white border-gray-900 cursor-pointer'
                  }`}>
                    {isUploadingNewImage ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    <span>{isUploadingNewImage ? 'Uploading...' : 'Upload Photo'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={isUploadingNewImage}
                      onChange={handleUploadNewBannerPhoto}
                      className="hidden"
                    />
                  </label>
                </div>

                <div className="relative">
                  <Link2 className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Paste image link (https://...) or upload a photo above"
                    value={newBanner.imageUrl}
                    onChange={(e) => {
                      setNewBannerImageError(false);
                      setNewBanner(prev => ({ ...prev, imageUrl: e.target.value }));
                    }}
                    className="w-full pl-8 pr-3 py-2 bg-white border border-gray-200 rounded-lg text-xs font-mono outline-none focus:ring-2 focus:ring-gray-900"
                  />
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] text-gray-500 font-medium">Stock Photos:</span>
                  {CAROUSEL_PRESETS.slice(0, 3).map((preset, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setNewBannerImageError(false);
                        setNewBanner(prev => ({ ...prev, imageUrl: preset.imageUrl }));
                      }}
                      className="px-2 py-0.5 rounded-lg bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 text-[10px] font-medium cursor-pointer"
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Badge Label</label>
                  <input
                    type="text"
                    placeholder="FEATURED"
                    value={newBanner.badge}
                    onChange={(e) => setNewBanner(prev => ({ ...prev, badge: e.target.value }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">CTA Button Text</label>
                  <input
                    type="text"
                    placeholder="Explore Auctions"
                    value={newBanner.ctaText}
                    onChange={(e) => setNewBanner(prev => ({ ...prev, ctaText: e.target.value }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Target Action Link</label>
                  <input
                    type="text"
                    placeholder="/auctions or /sell"
                    value={newBanner.targetUrl}
                    onChange={(e) => setNewBanner(prev => ({ ...prev, targetUrl: e.target.value }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Position</label>
                  <select
                    value={newBanner.position}
                    onChange={(e) => setNewBanner(prev => ({ ...prev, position: e.target.value as any }))}
                    className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none cursor-pointer"
                  >
                    <option value="hero">Hero Top Banner</option>
                    <option value="top_bar">Top Announcement Bar</option>
                    <option value="footer">Footer Banner</option>
                    <option value="popup">Modal Pop-up</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="isActiveToggle"
                  checked={newBanner.isActive}
                  onChange={(e) => setNewBanner(prev => ({ ...prev, isActive: e.target.checked }))}
                  className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                />
                <label htmlFor="isActiveToggle" className="font-medium text-gray-800 cursor-pointer">
                  Publish Live Immediately
                </label>
              </div>

              <div className="pt-3 flex justify-end gap-2 border-t border-gray-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddModal(false);
                    setNewBannerImageError(false);
                  }}
                  className="px-4 py-2 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 font-medium rounded-lg text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUploadingNewImage || isCreatingBanner}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-medium rounded-lg text-xs cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  {isCreatingBanner && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isCreatingBanner ? 'Saving Banner...' : 'Create & Save Banner'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Banner & Carousel Slides Modal */}
      {editingBanner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/50 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-lg max-w-4xl w-full my-auto shadow-lg border border-gray-200 flex flex-col max-h-[92vh] overflow-hidden">
            <div className="p-4 border-b border-gray-200 flex items-center justify-between bg-white">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-700 shrink-0">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold text-gray-900 text-base">Edit Banner & Carousel Slides</h3>
                    <span className="px-2 py-0.5 rounded-lg text-[11px] font-medium bg-gray-100 text-gray-700 border border-gray-200 tabular-nums">
                      {editingBanner.slides?.length || 1} Slides
                    </span>
                    <span className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border ${
                      editingBanner.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-gray-100 text-gray-600 border-gray-200'
                    }`}>
                      {editingBanner.isActive ? 'Active Live' : 'Inactive Draft'}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Customize images, destination links, badges, add or remove slides with live preview.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setEditingBanner(null)}
                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-6 flex-1">
              {editingBanner.slides && editingBanner.slides.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-gray-600 flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5" />
                      <span>Preview (Slide {editSlidePreviewIndex + 1} of {editingBanner.slides.length})</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditSlidePreviewIndex(prev => (prev - 1 + editingBanner.slides!.length) % editingBanner.slides!.length)}
                        className="px-2 py-1 rounded-lg bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 text-xs font-medium cursor-pointer inline-flex items-center gap-0.5"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditSlidePreviewIndex(prev => (prev + 1) % editingBanner.slides!.length)}
                        className="px-2 py-1 rounded-lg bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 text-xs font-medium cursor-pointer inline-flex items-center gap-0.5"
                      >
                        Next <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const currentSlide = editingBanner.slides[editSlidePreviewIndex] || editingBanner.slides[0];
                    const previewFailed = Boolean(slideImageErrors[editSlidePreviewIndex]);
                    return (
                      <div className="relative rounded-lg overflow-hidden h-48 sm:h-56 bg-gray-900 border border-gray-200">
                        <img
                          src={previewFailed ? heroLiveAuctionImg : (normalizeBannerImageUrl(currentSlide.imageUrl) || heroLiveAuctionImg)}
                          alt={currentSlide.title}
                          referrerPolicy="no-referrer"
                          onError={() => {
                            if (currentSlide.imageUrl?.trim()) {
                              setSlideImageErrors(prev => ({ ...prev, [editSlidePreviewIndex]: true }));
                            }
                          }}
                          className="w-full h-full object-cover object-center"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/50 to-black/30 p-4 sm:p-5 flex flex-col justify-between text-white pointer-events-none">
                          <div className="flex items-center justify-between pointer-events-auto">
                            {currentSlide.badge && (
                              <span className="px-2.5 py-1 rounded-lg text-[10px] font-semibold uppercase tracking-wider bg-red-600 text-white">
                                {currentSlide.badge}
                              </span>
                            )}
                            <span className="text-[11px] font-mono text-gray-200 bg-black/60 px-2 py-0.5 rounded-lg tabular-nums">
                              Slide {editSlidePreviewIndex + 1} / {editingBanner.slides.length}
                            </span>
                          </div>

                          <div className="space-y-1 max-w-xl pointer-events-auto">
                            <h4 className="text-base sm:text-lg font-semibold text-white leading-tight">
                              {currentSlide.title || 'Untitled Slide'}
                            </h4>
                            {currentSlide.subtitle && (
                              <p className="text-xs text-gray-200 line-clamp-2 leading-relaxed">
                                {currentSlide.subtitle}
                              </p>
                            )}
                            <div className="pt-1.5 flex items-center gap-2 flex-wrap">
                              <span className="px-3 py-1 rounded-lg bg-red-600 text-white font-medium text-xs">
                                {currentSlide.ctaText || 'Learn More'}
                              </span>
                              <span className="text-[11px] text-gray-200 font-mono bg-black/50 px-2 py-0.5 rounded-lg">
                                Target: {currentSlide.targetUrl || '/auctions'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="absolute bottom-2.5 right-3 flex items-center gap-1.5 z-10">
                          {editingBanner.slides.map((_, sIdx) => (
                            <button
                              key={sIdx}
                              type="button"
                              onClick={() => setEditSlidePreviewIndex(sIdx)}
                              className={`h-2 rounded-full transition-all cursor-pointer ${
                                sIdx === editSlidePreviewIndex ? 'w-6 bg-red-600' : 'w-2 bg-white/60 hover:bg-white'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              <div className="flex items-center justify-between border-b border-gray-200">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditActiveTab('slides')}
                    className={`pb-2.5 px-3 font-medium text-xs cursor-pointer border-b-2 transition inline-flex items-center gap-1.5 ${
                      editActiveTab === 'slides'
                        ? 'border-gray-900 text-gray-900'
                        : 'border-transparent text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Carousel Slides ({editingBanner.slides?.length || 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditActiveTab('banner')}
                    className={`pb-2.5 px-3 font-medium text-xs cursor-pointer border-b-2 transition inline-flex items-center gap-1.5 ${
                      editActiveTab === 'banner'
                        ? 'border-gray-900 text-gray-900'
                        : 'border-transparent text-gray-500 hover:text-gray-900'
                    }`}
                  >
                    <Settings className="w-3.5 h-3.5" />
                    Overall Banner Settings
                  </button>
                </div>

                {editActiveTab === 'slides' && (
                  <button
                    type="button"
                    onClick={handleAddSlide}
                    className="mb-1.5 px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white font-medium text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add New Slide</span>
                  </button>
                )}
              </div>

              {editActiveTab === 'slides' && (
                <div className="space-y-4">
                  <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-gray-500 shrink-0" />
                      <div>
                        <span className="font-semibold text-xs text-gray-900 block">Quick Automotive Slide Presets</span>
                        <span className="text-[11px] text-gray-500">Click any preset to append it as a new slide.</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {CAROUSEL_PRESETS.map((p, pIdx) => (
                        <button
                          key={pIdx}
                          type="button"
                          onClick={() => {
                            const newSlide: CarouselSlide = {
                              id: `slide_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
                              title: p.title,
                              subtitle: p.subtitle,
                              imageUrl: p.imageUrl,
                              targetUrl: p.targetUrl,
                              badge: p.badge,
                              ctaText: p.ctaText
                            };
                            const next = [...(editingBanner.slides || []), newSlide];
                            setEditingBanner({ ...editingBanner, isCarousel: true, slides: next });
                            setEditSlidePreviewIndex(next.length - 1);
                          }}
                          className="px-2.5 py-1 bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-lg text-[11px] font-medium cursor-pointer transition"
                        >
                          + {p.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-4">
                    {editingBanner.slides && editingBanner.slides.map((slide, sIdx) => {
                      const isCurrentPreview = sIdx === editSlidePreviewIndex;
                      const isConfirmingSlideRemove = confirmRemoveSlideIdx === sIdx;
                      return (
                        <div
                          key={slide.id || sIdx}
                          className={`p-4 rounded-lg border transition-all ${
                            isCurrentPreview
                              ? 'bg-white border-gray-900 ring-1 ring-gray-900'
                              : 'bg-gray-50 border-gray-200'
                          }`}
                        >
                          <div className="flex items-center justify-between pb-3 border-b border-gray-200 flex-wrap gap-2">
                            <div className="flex items-center gap-2.5">
                              <img
                                src={slideImageErrors[sIdx] ? heroLiveAuctionImg : (normalizeBannerImageUrl(slide.imageUrl) || heroLiveAuctionImg)}
                                alt="Thumb"
                                referrerPolicy="no-referrer"
                                onError={() => {
                                  if (slide.imageUrl?.trim()) {
                                    setSlideImageErrors(prev => ({ ...prev, [sIdx]: true }));
                                  }
                                }}
                                className="w-12 h-8 rounded-lg object-cover border border-gray-200"
                              />
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-semibold uppercase bg-gray-900 text-white tabular-nums">
                                    Slide #{sIdx + 1}
                                  </span>
                                  <h4 className="font-semibold text-xs text-gray-900 truncate max-w-[200px]">
                                    {slide.title || 'Untitled Slide'}
                                  </h4>
                                </div>
                                <span className="text-[11px] font-mono text-gray-500 block truncate">
                                  Link: {slide.targetUrl || '/auctions'}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditSlidePreviewIndex(sIdx)}
                                className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition inline-flex items-center gap-1 border ${
                                  isCurrentPreview
                                    ? 'bg-gray-900 text-white border-gray-900'
                                    : 'bg-white text-gray-700 hover:bg-gray-100 border-gray-200'
                                }`}
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>{isCurrentPreview ? 'Viewing' : 'View'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={sIdx === 0}
                                onClick={() => handleMoveSlide(sIdx, 'up')}
                                className="w-7 h-7 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                                title="Move Slide Up"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={sIdx === (editingBanner.slides?.length || 1) - 1}
                                onClick={() => handleMoveSlide(sIdx, 'down')}
                                className="w-7 h-7 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                                title="Move Slide Down"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={(editingBanner.slides?.length || 0) <= 1}
                                onClick={() => handleRemoveSlide(sIdx)}
                                className={`px-2.5 py-1 rounded-lg text-xs font-medium disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-1 border ${
                                  isConfirmingSlideRemove
                                    ? 'bg-red-600 text-white border-red-600'
                                    : 'bg-red-50 text-red-600 hover:bg-red-100 border-red-200'
                                }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>{isConfirmingSlideRemove ? 'Confirm Delete' : 'Delete Slide'}</span>
                              </button>
                            </div>
                          </div>

                          <div className="pt-3.5 space-y-3">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-[11px] font-medium text-gray-700 mb-1">
                                  Slide Title *
                                </label>
                                <input
                                  type="text"
                                  value={slide.title || ''}
                                  onChange={(e) => handleUpdateSlideField(sIdx, 'title', e.target.value)}
                                  placeholder="e.g. Auksion Premier Supercar Auctions"
                                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                                />
                              </div>

                              <div>
                                <label className="block text-[11px] font-medium text-gray-700 mb-1">
                                  Badge Label (Optional)
                                </label>
                                <input
                                  type="text"
                                  value={slide.badge || ''}
                                  onChange={(e) => handleUpdateSlideField(sIdx, 'badge', e.target.value)}
                                  placeholder="e.g. LIVE AUCTIONS DAILY"
                                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                                />
                                <div className="flex items-center gap-1 mt-1 flex-wrap">
                                  {BADGE_PRESETS.slice(0, 4).map((bg, bIdx) => (
                                    <button
                                      key={bIdx}
                                      type="button"
                                      onClick={() => handleUpdateSlideField(sIdx, 'badge', bg)}
                                      className="text-[10px] font-medium px-1.5 py-0.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 cursor-pointer"
                                    >
                                      {bg}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>

                            <div>
                              <label className="block text-[11px] font-medium text-gray-700 mb-1">
                                Subtitle / Hook Description
                              </label>
                              <textarea
                                rows={2}
                                value={slide.subtitle || ''}
                                onChange={(e) => handleUpdateSlideField(sIdx, 'subtitle', e.target.value)}
                                placeholder="e.g. Bid on authenticated luxury supercars with real-time bidding."
                                className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900 resize-none"
                              />
                            </div>

                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <label className="block text-[11px] font-medium text-gray-700">
                                  Slide Photo (Upload File or Link Image URL) *
                                </label>
                                <div className="flex items-center gap-2">
                                  <label className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 border transition ${
                                    uploadingSlideIdx === sIdx
                                      ? 'bg-gray-200 text-gray-500 border-gray-300 cursor-wait'
                                      : 'bg-gray-900 hover:bg-black text-white border-gray-900 cursor-pointer'
                                  }`}>
                                    {uploadingSlideIdx === sIdx ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                                    <span>{uploadingSlideIdx === sIdx ? 'Uploading...' : 'Upload Photo'}</span>
                                    <input
                                      type="file"
                                      accept="image/*"
                                      disabled={uploadingSlideIdx === sIdx}
                                      onChange={(e) => handleUploadSlidePhoto(sIdx, e)}
                                      className="hidden"
                                    />
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => setShowPresetPickerForSlide(showPresetPickerForSlide === sIdx ? null : sIdx)}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-gray-700 hover:text-gray-900 bg-white hover:bg-gray-100 border border-gray-200 cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <ImageIcon className="w-3.5 h-3.5" />
                                    <span>{showPresetPickerForSlide === sIdx ? 'Close Presets' : 'Presets'}</span>
                                  </button>
                                </div>
                              </div>
                              <div className="relative flex items-center">
                                <Link2 className="w-3.5 h-3.5 text-gray-400 absolute left-3 pointer-events-none" />
                                <input
                                  type="text"
                                  value={slide.imageUrl || ''}
                                  onChange={(e) => handleUpdateSlideField(sIdx, 'imageUrl', e.target.value)}
                                  placeholder="https://... or upload a photo above"
                                  className="w-full pl-8 pr-8 py-2 bg-white border border-gray-200 rounded-lg text-xs font-mono outline-none focus:ring-2 focus:ring-gray-900"
                                />
                                {slide.imageUrl && (
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateSlideField(sIdx, 'imageUrl', '')}
                                    title="Clear image URL"
                                    className="absolute right-2 p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              {slideImageErrors[sIdx] && slide.imageUrl?.trim() && (
                                <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                  <span>Linked URL failed to load in preview. Please verify it is a direct image URL or upload a photo file.</span>
                                </p>
                              )}

                              {showPresetPickerForSlide === sIdx && (
                                <div className="mt-2 p-3 bg-white border border-gray-200 rounded-lg shadow-xs grid grid-cols-2 sm:grid-cols-3 gap-2">
                                  {CAROUSEL_PRESETS.map((preset, prIdx) => (
                                    <div
                                      key={prIdx}
                                      onClick={() => handleApplyPresetToSlide(sIdx, preset)}
                                      className="rounded-lg overflow-hidden border border-gray-200 hover:border-gray-900 cursor-pointer transition flex flex-col justify-between"
                                    >
                                      <img
                                        src={preset.imageUrl}
                                        alt={preset.name}
                                        className="h-16 w-full object-cover"
                                      />
                                      <div className="p-1.5 bg-white text-[11px]">
                                        <span className="font-semibold text-gray-900 block truncate">{preset.name}</span>
                                        <span className="text-gray-500 text-[10px] block truncate">{preset.title}</span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                              <div>
                                <label className="block text-[11px] font-medium text-gray-700 mb-1">
                                  Destination Link (`targetUrl`) *
                                </label>
                                <input
                                  type="text"
                                  value={slide.targetUrl || ''}
                                  onChange={(e) => handleUpdateSlideField(sIdx, 'targetUrl', e.target.value)}
                                  placeholder="/auctions or /sell"
                                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs font-mono font-medium text-gray-900 outline-none focus:ring-2 focus:ring-gray-900"
                                />
                                <div className="flex items-center gap-1 mt-1 flex-wrap">
                                  {TARGET_LINK_PRESETS.map((link, lIdx) => (
                                    <button
                                      key={lIdx}
                                      type="button"
                                      onClick={() => handleUpdateSlideField(sIdx, 'targetUrl', link.path)}
                                      className={`text-[10px] font-medium px-2 py-0.5 rounded-lg cursor-pointer border ${
                                        slide.targetUrl === link.path
                                          ? 'bg-gray-900 text-white border-gray-900'
                                          : 'bg-gray-100 hover:bg-gray-200 text-gray-700 border-gray-200'
                                      }`}
                                    >
                                      {link.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div>
                                <label className="block text-[11px] font-medium text-gray-700 mb-1">
                                  CTA Button Text
                                </label>
                                <input
                                  type="text"
                                  value={slide.ctaText || ''}
                                  onChange={(e) => handleUpdateSlideField(sIdx, 'ctaText', e.target.value)}
                                  placeholder="e.g. Explore Live Auctions"
                                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                                />
                                <span className="text-[11px] text-gray-400 mt-1 block">
                                  Clickable button shown on this slide.
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {editActiveTab === 'banner' && (
                <div className="space-y-4 max-w-xl">
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Banner Identifier</label>
                    <input
                      type="text"
                      disabled
                      value={editingBanner.id}
                      className="w-full px-3 py-2 bg-gray-100 border border-gray-200 rounded-lg text-xs font-mono text-gray-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Overall Banner Title *</label>
                    <input
                      type="text"
                      value={editingBanner.title}
                      onChange={(e) => setEditingBanner({ ...editingBanner, title: e.target.value })}
                      placeholder="e.g. Auksion Premier Live Auctions"
                      className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Overall Subtitle</label>
                    <textarea
                      rows={2}
                      value={editingBanner.subtitle || ''}
                      onChange={(e) => setEditingBanner({ ...editingBanner, subtitle: e.target.value })}
                      placeholder="e.g. Bid on authenticated luxury supercars..."
                      className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gray-900 resize-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Display Position</label>
                      <select
                        value={editingBanner.position}
                        onChange={(e) => setEditingBanner({ ...editingBanner, position: e.target.value as any })}
                        className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-xs outline-none cursor-pointer"
                      >
                        <option value="hero">Hero Top Banner</option>
                        <option value="top_bar">Top Announcement Bar</option>
                        <option value="footer">Footer Banner</option>
                        <option value="popup">Modal Pop-up</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">Banner Type</label>
                      <div className="flex items-center gap-2 pt-2">
                        <input
                          type="checkbox"
                          id="isCarouselToggle"
                          checked={Boolean(editingBanner.isCarousel)}
                          onChange={(e) => setEditingBanner({ ...editingBanner, isCarousel: e.target.checked })}
                          className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                        />
                        <label htmlFor="isCarouselToggle" className="font-medium text-gray-800 text-xs cursor-pointer">
                          Multi-Slide Carousel
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 flex items-center justify-between">
                    <div>
                      <span className="font-semibold text-xs text-gray-900 block">Publish Live Status</span>
                      <span className="text-[11px] text-gray-500">
                        {editingBanner.isActive ? 'Banner is live and visible on the website.' : 'Banner is hidden on the website.'}
                      </span>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingBanner.isActive}
                        onChange={(e) => setEditingBanner({ ...editingBanner, isActive: e.target.checked })}
                        className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                      />
                      <span className={`text-xs font-medium ${editingBanner.isActive ? 'text-emerald-700' : 'text-gray-500'}`}>
                        {editingBanner.isActive ? 'Active Live' : 'Inactive'}
                      </span>
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 border-t border-gray-200 flex items-center justify-between bg-gray-50">
              <span className="text-xs text-gray-500 font-medium tabular-nums">
                Total Slides: <span className="font-semibold text-gray-900">{editingBanner.slides?.length || 1}</span>
              </span>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setEditingBanner(null)}
                  className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 font-medium rounded-lg text-xs border border-gray-200 cursor-pointer transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSavingEdit}
                  onClick={() => handleSaveEditedBanner()}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-medium rounded-lg text-xs disabled:opacity-50 cursor-pointer transition inline-flex items-center gap-1.5"
                >
                  {isSavingEdit ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving Changes...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Changes Live</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
