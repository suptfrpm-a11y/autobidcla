import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Globe,
  FileText,
  Type as TypeIcon,
  AtSign,
  Camera,
  ShieldCheck,
  Users,
  Check,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Upload,
  Search,
  Sparkles,
  LogOut,
  Clock,
  Loader2,
  Lock
} from 'lucide-react';
import { User } from '../types';
import {
  db,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  collection,
  query,
  where,
  limit,
  OperationType,
  buildFirestoreErrorInfo
} from '../firebase';
import { fetchUsersSamplePage, searchUsersByPrefix } from '../utils/userCache';
import { AUTOBID_TERMS_SECTIONS, TERMS_EFFECTIVE_DATE, TERMS_VERSION } from '../constants/termsAndConditions';
import {
  TEXT_SIZE_PRESETS,
  DEFAULT_TEXT_SIZE_PX
} from '../utils/accountManager';
import {
  buildValidUsernameBase,
  sanitizeInstagramUsername,
  validateInstagramUsername
} from '../utils/username';
import { compressImage } from '../utils/imageCompression';
import { uploadDataUrlToStorage } from '../utils/storageUpload';
import { authFetch } from '../utils/apiClient';

export interface OnboardingWizardProps {
  currentUser: User;
  currentLanguage: string;
  textSizePx: number;
  t: any;
  onLanguageChange: (lang: string) => void;
  onTextSizeChange: (px: number) => void;
  onUserPatched: (patch: Partial<User>) => void;
  onOpenVerification: () => void;
  onFollowToggle: (targetUser: User) => Promise<void>;
  isFollowLoading?: boolean;
  onLogout: () => void;
}

type OnboardingStepNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const LANGUAGE_OPTIONS: { key: string; nativeLabel: string; region: string }[] = [
  { key: 'English (US)', nativeLabel: 'English (US)', region: 'Global' },
  { key: 'Hindi', nativeLabel: 'हिन्दी', region: 'India' },
  { key: 'Marathi', nativeLabel: 'मराठी', region: 'India' },
  { key: 'Gujarati', nativeLabel: 'ગુજરાતી', region: 'India' },
  { key: 'Tamil', nativeLabel: 'தமிழ்', region: 'India' },
  { key: 'Telugu', nativeLabel: 'తెలుగు', region: 'India' },
  { key: 'Kannada', nativeLabel: 'ಕನ್ನಡ', region: 'India' },
  { key: 'Malayalam', nativeLabel: 'മലയാളം', region: 'India' },
  { key: 'Punjabi', nativeLabel: 'ਪੰਜਾਬੀ', region: 'India' },
  { key: 'Odia', nativeLabel: 'ଓଡ଼ିଆ', region: 'India' },
  { key: 'Sanskrit', nativeLabel: 'संस्कृतम्', region: 'India' },
  { key: 'Urdu', nativeLabel: 'اردو', region: 'RTL' },
  { key: 'Arabic', nativeLabel: 'العربية', region: 'RTL' },
  { key: 'Español', nativeLabel: 'Español', region: 'International' },
  { key: 'Français', nativeLabel: 'Français', region: 'International' },
  { key: 'Deutsch', nativeLabel: 'Deutsch', region: 'International' },
  { key: '日本語', nativeLabel: '日本語', region: 'Japan' }
];

const TEXT_SIZE_DISPLAY_LABELS: Record<string, { title: string; desc: string }> = {
  small: { title: 'Small', desc: 'Compact view for high information density' },
  default: { title: 'Default', desc: 'Balanced standard reading size' },
  medium: { title: 'Medium', desc: 'Slightly enlarged for relaxed scanning' },
  large: { title: 'Large', desc: 'Clear and bold visibility across screens' },
  xlarge: { title: 'Extra Large', desc: 'Maximum readability and word magnification' }
};

function resolveInitialStep(user: User): OnboardingStepNumber {
  if (user.agreedToTerms !== true) {
    if (user.onboardingStep === 2) return 2;
    return 1;
  }
  const step = Number(user.onboardingStep);
  if (Number.isInteger(step) && step >= 3 && step <= 7) {
    return step as OnboardingStepNumber;
  }
  return 3;
}

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  currentUser,
  currentLanguage,
  textSizePx,
  t,
  onLanguageChange,
  onTextSizeChange,
  onUserPatched,
  onOpenVerification,
  onFollowToggle,
  isFollowLoading = false,
  onLogout
}) => {
  const [step, setStep] = useState<OnboardingStepNumber>(() => resolveInitialStep(currentUser));
  const [selectedLang, setSelectedLang] = useState<string>(currentUser.preferredLanguage || currentLanguage || 'English (US)');
  const [selectedTextPx, setSelectedTextPx] = useState<number>(currentUser.textSizePx || textSizePx || DEFAULT_TEXT_SIZE_PX);

  // Step 4: Username state
  const [usernameInput, setUsernameInput] = useState<string>('');
  const [usernameStatus, setUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
  const [usernameHint, setUsernameHint] = useState<string | null>(null);
  const [usernameSuggestions, setUsernameSuggestions] = useState<string[]>([]);

  // Step 5: Photo state
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string>(currentUser.avatarUrl || '');
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 7: Find People state
  const [peopleSearch, setPeopleSearch] = useState('');
  const [directoryUsers, setDirectoryUsers] = useState<User[]>([]);
  const [isLoadingPeople, setIsLoadingPeople] = useState(false);

  // Saving & Error Feedback
  const [isSaving, setIsSaving] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);

  const stepsMeta = [
    { num: 1 as const, label: 'Language', icon: Globe },
    { num: 2 as const, label: 'Terms', icon: FileText },
    { num: 3 as const, label: 'Text Size', icon: TypeIcon },
    { num: 4 as const, label: 'Username', icon: AtSign },
    { num: 5 as const, label: 'Photo', icon: Camera },
    { num: 6 as const, label: 'Verify ID', icon: ShieldCheck },
    { num: 7 as const, label: 'Find People', icon: Users }
  ];

  const persistUserFields = async (patch: Record<string, any>) => {
    const userRef = doc(db, 'users', currentUser.id);
    try {
      await updateDoc(userRef, patch);
      onUserPatched(patch as Partial<User>);
    } catch (err: any) {
      const info = buildFirestoreErrorInfo(err, OperationType.UPDATE, `users/${currentUser.id}`);
      console.error('Onboarding update error:', JSON.stringify(info));
      throw err;
    }
  };

  // Step 1 -> Step 2
  const handleConfirmLanguage = async () => {
    setStepError(null);
    setIsSaving(true);
    try {
      onLanguageChange(selectedLang);
      await persistUserFields({
        preferredLanguage: selectedLang,
        onboardingStep: 2
      });
      setStep(2);
    } catch (err: any) {
      setStepError(err?.message || 'Could not save language preference. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Step 2 -> Step 3
  const handleAgreeTerms = async () => {
    setStepError(null);
    setIsSaving(true);
    try {
      const now = Date.now();
      await persistUserFields({
        agreedToTerms: true,
        agreedToTermsAt: now,
        onboardingStep: 3
      });
      setStep(3);
    } catch (err: any) {
      setStepError(err?.message || 'Could not record your agreement. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Step 3 -> Step 4
  const handleConfirmTextSize = async () => {
    setStepError(null);
    setIsSaving(true);
    try {
      onTextSizeChange(selectedTextPx);
      await persistUserFields({
        textSizePx: selectedTextPx,
        onboardingStep: 4
      });
      setStep(4);
    } catch (err: any) {
      setStepError(err?.message || 'Could not save text size preference. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Live debounced username availability check for Step 4
  useEffect(() => {
    if (step !== 4) return;
    const raw = usernameInput.trim();
    if (!raw) {
      setUsernameStatus('idle');
      setUsernameHint(null);
      setUsernameSuggestions([]);
      return;
    }

    const validation = validateInstagramUsername(raw);
    if (!validation.isValid) {
      setUsernameStatus('invalid');
      setUsernameHint(validation.error || 'Invalid username format.');
      setUsernameSuggestions([]);
      return;
    }

    const clean = sanitizeInstagramUsername(raw);
    if (clean === sanitizeInstagramUsername(currentUser.username || '')) {
      setUsernameStatus('available');
      setUsernameHint(`@${clean} is assigned to your account and ready.`);
      setUsernameSuggestions([]);
      return;
    }

    let cancelled = false;
    setUsernameStatus('checking');
    setUsernameHint(`Checking @${clean} availability...`);
    setUsernameSuggestions([]);

    const timer = setTimeout(async () => {
      const findAlternativeSuggestions = async (baseRaw: string): Promise<string[]> => {
        const base = buildValidUsernameBase(baseRaw);
        const candidates = [
          `${base.slice(0, 26)}_1`,
          `${base.slice(0, 26)}_2`,
          `${base.slice(0, 24)}_${Math.floor(100 + Math.random() * 900)}`
        ];
        const free: string[] = [];
        const snaps = await Promise.all(
          candidates.map((c) => getDoc(doc(db, 'usernames', c)).catch(() => null))
        );
        snaps.forEach((snap, idx) => {
          if (!snap?.exists()) free.push(candidates[idx]);
        });
        return free.slice(0, 3);
      };

      try {
        // 1. Check Firestore lock doc + users collection directly
        const [lockSnap, usersSnap] = await Promise.all([
          getDoc(doc(db, 'usernames', clean)).catch(() => null),
          getDocs(query(collection(db, 'users'), where('username', '==', clean), limit(1))).catch(() => null)
        ]);

        if (cancelled) return;

        const takenByLock = Boolean(lockSnap?.exists() && lockSnap.data()?.uid !== currentUser.id);
        const takenByUser = Boolean(
          usersSnap && !usersSnap.empty && usersSnap.docs[0].id !== currentUser.id
        );

        if (takenByLock || takenByUser) {
          const suggestions = await findAlternativeSuggestions(clean);
          if (cancelled) return;
          setUsernameStatus('taken');
          setUsernameHint(`@${clean} already exists. Please choose another username.`);
          setUsernameSuggestions(suggestions);
          return;
        }

        // 2. Also cross-check backend directory endpoint cleanly
        const apiRes = await authFetch(
          `/api/auth/check-username?username=${encodeURIComponent(clean)}`,
          {},
          2500
        ).catch(() => null);
        if (cancelled) return;

        if (apiRes && apiRes.ok) {
          const apiData = await apiRes.json().catch(() => null);
          if (apiData?.success && apiData.available === false) {
            const suggestions = await findAlternativeSuggestions(clean);
            if (cancelled) return;
            setUsernameStatus('taken');
            setUsernameHint(apiData.error || `@${clean} already exists. Please choose another username.`);
            setUsernameSuggestions(suggestions);
            return;
          }
        }

        setUsernameStatus('available');
        setUsernameHint(`@${clean} is available!`);
        setUsernameSuggestions([]);
      } catch {
        if (!cancelled) {
          setUsernameStatus('idle');
          setUsernameHint(null);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usernameInput, step, currentUser.id, currentUser.username]);

  // Step 4 -> Step 5 (Atomic unique username claim)
  const handleConfirmUsername = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setStepError(null);

    const targetRaw = usernameInput.trim() || currentUser.username || '';
    const validation = validateInstagramUsername(targetRaw);
    if (!validation.isValid) {
      setUsernameStatus('invalid');
      setUsernameHint(validation.error || 'Please choose a valid username.');
      return;
    }

    const chosen = sanitizeInstagramUsername(targetRaw);

    setIsSaving(true);
    try {
      const regRes = await authFetch('/api/auth/register-username', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: chosen })
      });
      const regData = await regRes.json().catch(() => ({}));
      if (regRes.status === 409) {
        setUsernameStatus('taken');
        setUsernameHint(regData?.error || `@${chosen} already exists. Please choose another username.`);
        setIsSaving(false);
        return;
      }
      if (!regRes.ok || !regData?.success) {
        throw new Error(regData?.error || 'Unable to claim username.');
      }

      await updateDoc(doc(db, 'users', currentUser.id), {
        onboardingStep: 5
      });

      onUserPatched({ username: chosen, onboardingStep: 5 });
      setStep(5);
    } catch (err: any) {
      if (err?.message === 'USERNAME_TAKEN') {
        setUsernameStatus('taken');
        setUsernameHint(`@${chosen} already exists. Please choose another username.`);
      } else {
        const info = buildFirestoreErrorInfo(err, OperationType.WRITE, `users/${currentUser.id}`);
        console.error('Error reserving username in onboarding:', JSON.stringify(info));
        setStepError(err?.message || 'Unable to save username. Please try again.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  // Step 5: Handle image upload
  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoError(null);
    setIsUploadingPhoto(true);
    try {
      const compressed = await compressImage(file, 512, 512, 0.78);
      const uploadedUrl = await uploadDataUrlToStorage(compressed.url, 'avatars', currentUser.id);
      setPhotoPreviewUrl(uploadedUrl);
    } catch (err: any) {
      setPhotoError(err?.message || 'Failed to process selected photo. Please try another image.');
    } finally {
      setIsUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSavePhotoStep = async (skipPhoto: boolean) => {
    setStepError(null);
    setIsSaving(true);
    try {
      const patch: Record<string, any> = { onboardingStep: 6 };
      if (!skipPhoto && photoPreviewUrl && photoPreviewUrl !== currentUser.avatarUrl) {
        patch.avatarUrl = photoPreviewUrl;
      }
      await persistUserFields(patch);
      setStep(6);
    } catch (err: any) {
      setStepError(err?.message || 'Could not update profile photo. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Step 6 -> Step 7
  const handleAdvanceFromVerification = async () => {
    setStepError(null);
    setIsSaving(true);
    try {
      await persistUserFields({ onboardingStep: 7 });
      setStep(7);
    } catch (err: any) {
      setStepError(err?.message || 'Could not proceed. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Step 7: Load bounded people list lazily when entering Step 7
  useEffect(() => {
    if (step !== 7) return;
    let cancelled = false;
    const clean = peopleSearch.trim().toLowerCase().replace(/^@+/, '');
    setIsLoadingPeople(true);

    const timer = setTimeout(async () => {
      try {
        const list = clean.length >= 1
          ? await searchUsersByPrefix(clean, 25)
          : await fetchUsersSamplePage(30);
        if (cancelled) return;
        const blockedSet = new Set(currentUser.blockedUserIds || []);
        setDirectoryUsers(
          list.filter(
            (u) =>
              u?.id &&
              u.id !== currentUser.id &&
              !u.isDeleted &&
              u.suspensionStatus !== 'permanent' &&
              !blockedSet.has(u.id)
          )
        );
      } catch (err) {
        console.warn('Onboarding find people error:', err);
      } finally {
        if (!cancelled) setIsLoadingPeople(false);
      }
    }, clean.length >= 1 ? 260 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, currentUser.id, peopleSearch]);

  const filteredPeople = useMemo(() => {
    const q = peopleSearch.trim().toLowerCase().replace(/^@+/, '');
    const list = directoryUsers.filter((u) => {
      if (!q) return true;
      return (
        (u.username || '').toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q)
      );
    });
    return list.sort((a, b) => (b.followers || 0) - (a.followers || 0));
  }, [directoryUsers, peopleSearch]);

  // Final completion
  const handleFinishOnboarding = async () => {
    setStepError(null);
    setIsSaving(true);
    try {
      const completedAt = Date.now();
      await persistUserFields({
        onboardingCompleted: true,
        onboardingCompletedAt: completedAt,
        onboardingStep: 7
      });
    } catch (err: any) {
      setStepError(err?.message || 'Could not finalize setup. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const effectivePreviewPreset = useMemo(() => {
    return TEXT_SIZE_PRESETS.find((p) => p.px === selectedTextPx) || TEXT_SIZE_PRESETS[1];
  }, [selectedTextPx]);

  const progressPercent = Math.round((step / 7) * 100);

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 flex flex-col items-center justify-center py-6 px-3 sm:px-6">
      <div className="w-full max-w-2xl bg-white border border-gray-200 rounded-3xl shadow-xl overflow-hidden">
        {/* Top Progress Header */}
        <div className="bg-gradient-to-r from-gray-900 via-slate-900 to-gray-800 px-5 py-5 sm:px-8 text-white">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center font-black text-white shadow-sm">
                AB
              </div>
              <div>
                <h1 className="text-sm sm:text-base font-black tracking-tight">Welcome to Auksion</h1>
                <p className="text-[11px] text-gray-300">
                  Step {step} of 7 • Account Setup
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-300 hover:text-white px-2.5 py-1.5 rounded-lg hover:bg-white/10 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>

          {/* Stepper Pills */}
          <div className="grid grid-cols-7 gap-1.5">
            {stepsMeta.map((s) => {
              const Icon = s.icon;
              const isDone = s.num < step;
              const isCurrent = s.num === step;
              return (
                <div key={s.num} className="flex flex-col items-center gap-1">
                  <div
                    className={`w-full h-1.5 rounded-full transition-all ${
                      isDone
                        ? 'bg-emerald-400'
                        : isCurrent
                        ? 'bg-red-500'
                        : 'bg-white/15'
                    }`}
                  />
                  <div
                    className={`hidden sm:flex items-center gap-1 text-[10px] font-semibold ${
                      isCurrent ? 'text-white' : isDone ? 'text-emerald-300' : 'text-gray-400'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    <span className="truncate">{s.label}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="sm:hidden mt-2 text-[11px] text-gray-300 flex justify-between">
            <span>{stepsMeta[step - 1]?.label}</span>
            <span>{progressPercent}%</span>
          </div>
        </div>

        {/* Main Content Body */}
        <div className="p-5 sm:p-8 space-y-5">
          {stepError && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          {/* STEP 1: SELECT LANGUAGE */}
          {step === 1 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <Globe className="w-4 h-4" />
                  <span>Step 1 • {t.language || 'Language'}</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  Choose Your Preferred Language
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  Menus, buttons, auction labels, and reading direction update immediately. You can change this anytime in Settings.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[340px] overflow-y-auto pr-1">
                {LANGUAGE_OPTIONS.map((lang) => {
                  const active = selectedLang === lang.key;
                  return (
                    <button
                      key={lang.key}
                      type="button"
                      onClick={() => {
                        setSelectedLang(lang.key);
                        onLanguageChange(lang.key);
                      }}
                      className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-red-600 text-white border-red-600 shadow-md shadow-red-600/20'
                          : 'bg-gray-50 text-gray-800 border-gray-200 hover:border-red-300 hover:bg-red-50/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold truncate">{lang.nativeLabel}</div>
                        <div className={`text-[10px] truncate ${active ? 'text-red-100' : 'text-gray-400'}`}>
                          {lang.key}
                        </div>
                      </div>
                      {active && <Check className="w-4 h-4 shrink-0 text-white" />}
                    </button>
                  );
                })}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleConfirmLanguage}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>Continue with {selectedLang}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: TERMS & CONDITIONS */}
          {step === 2 && (
            <div className="space-y-5 animate-fade-in">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                    <FileText className="w-4 h-4" />
                    <span>Step 2 • Platform Legal Agreement</span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                    Auksion Terms & Conditions
                  </h2>
                  <p className="text-xs text-gray-500 mt-1">
                    Version {TERMS_VERSION} • Effective {TERMS_EFFECTIVE_DATE}. Please review and agree before setting up your account.
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-red-50/70 border border-red-100 text-xs text-red-900 font-medium leading-relaxed">
                By selecting <strong>I Agree & Continue</strong>, you confirm that you are at least 18 years old and agree to abide by Auksion&apos;s marketplace rules, unique handle policy, verification requirements, binding auction bids, and escrow settlement terms.
              </div>

              <div className="border border-gray-200 rounded-2xl bg-gray-50/60 p-4 sm:p-5 max-h-[340px] overflow-y-auto space-y-4">
                {AUTOBID_TERMS_SECTIONS.map((section) => (
                  <div key={section.id} className="bg-white border border-gray-100 rounded-xl p-3.5 shadow-2xs space-y-1.5">
                    <h3 className="text-xs sm:text-sm font-bold text-gray-900 flex items-center gap-2">
                      <span className="w-5 h-5 rounded-md bg-red-100 text-red-600 font-black text-[11px] flex items-center justify-center shrink-0">
                        {section.number}
                      </span>
                      <span>{section.title}</span>
                    </h3>
                    <p className="text-[11px] font-semibold text-gray-500">{section.summary}</p>
                    <ul className="space-y-1 pt-1">
                      {section.clauses.map((clause, idx) => (
                        <li key={idx} className="text-xs text-gray-700 leading-relaxed flex items-start gap-2">
                          <span className="text-red-500 font-bold mt-0.5">•</span>
                          <span>{clause}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(1)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Language</span>
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleAgreeTerms}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>I Agree & Continue</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: TEXT SIZE SELECTION */}
          {step === 3 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <TypeIcon className="w-4 h-4" />
                  <span>Step 3 • {t.testSizeAdjustment || 'Test Size Adjustment'}</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  Select Your Text Size
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  Pick how comfortable text looks across Auksion. Preview updates instantly.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {TEXT_SIZE_PRESETS.map((preset) => {
                  const active = selectedTextPx === preset.px;
                  const meta = TEXT_SIZE_DISPLAY_LABELS[preset.id] || { title: preset.label, desc: '' };
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setSelectedTextPx(preset.px);
                        onTextSizeChange(preset.px);
                      }}
                      className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                        active
                          ? 'bg-red-600 text-white border-red-600 shadow-md shadow-red-600/20'
                          : 'bg-gray-50 text-gray-800 border-gray-200 hover:border-red-300 hover:bg-red-50/40'
                      }`}
                    >
                      <div>
                        <div className="text-sm font-bold flex items-center gap-2">
                          <span>{meta.title}</span>
                          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${active ? 'bg-white/20 text-white' : 'bg-gray-200 text-gray-600'}`}>
                            {preset.percent}%
                          </span>
                        </div>
                        <p className={`text-[11px] mt-0.5 ${active ? 'text-red-100' : 'text-gray-500'}`}>
                          {meta.desc}
                        </p>
                      </div>
                      {active && <CheckCircle2 className="w-5 h-5 shrink-0 text-white" />}
                    </button>
                  );
                })}
              </div>

              {/* Live Preview Box */}
              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4 space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                  Live Preview • {TEXT_SIZE_DISPLAY_LABELS[effectivePreviewPreset.id]?.title || effectivePreviewPreset.label} ({selectedTextPx}px)
                </div>
                <div className="text-base font-bold text-gray-900">
                  2024 Porsche 911 GT3 RS • Live Auction
                </div>
                <p className="text-sm text-gray-600">
                  Current Bid: ₹1,85,00,000 — All text and menus resize dynamically for comfortable reading.
                </p>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(2)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Terms</span>
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleConfirmTextSize}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>Confirm Text Size</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: CHOOSE UNIQUE USERNAME */}
          {step === 4 && (
            <form onSubmit={handleConfirmUsername} className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <AtSign className="w-4 h-4" />
                  <span>Step 4 • Unique Profile Handle</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  Choose Your Username
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  Every member has a unique <span className="font-semibold text-gray-800">@username</span>. Use 3–30 lowercase letters, numbers, underscores (_), or periods (.).
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Username
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-black text-base">@</span>
                  <input
                    type="text"
                    autoFocus
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(sanitizeInstagramUsername(e.target.value))}
                    placeholder={currentUser.username || 'choose_unique_username'}
                    className={`w-full pl-9 pr-10 py-3.5 rounded-2xl border bg-white text-sm sm:text-base font-semibold text-gray-900 outline-none transition ${
                      usernameStatus === 'taken' || usernameStatus === 'invalid'
                        ? 'border-red-400 focus:ring-4 focus:ring-red-100'
                        : usernameStatus === 'available'
                        ? 'border-emerald-400 focus:ring-4 focus:ring-emerald-100'
                        : 'border-gray-300 focus:border-red-400 focus:ring-4 focus:ring-red-100'
                    }`}
                  />
                  <div className="absolute right-3.5 top-1/2 -translate-y-1/2">
                    {usernameStatus === 'checking' && <Loader2 className="w-4 h-4 text-gray-400 animate-spin" />}
                    {usernameStatus === 'available' && <CheckCircle2 className="w-5 h-5 text-emerald-600" />}
                    {(usernameStatus === 'taken' || usernameStatus === 'invalid') && <AlertTriangle className="w-5 h-5 text-rose-600" />}
                  </div>
                </div>

                {usernameHint ? (
                  <p
                    className={`text-xs font-semibold mt-2 ${
                      usernameStatus === 'taken' || usernameStatus === 'invalid'
                        ? 'text-red-600'
                        : usernameStatus === 'available'
                        ? 'text-emerald-600'
                        : 'text-gray-500'
                    }`}
                  >
                    {usernameHint}
                  </p>
                ) : (
                  <p className="text-xs text-gray-500 mt-2">
                    Temporary handle assigned: <strong className="text-gray-800">@{currentUser.username}</strong>. Leave empty to keep it, or type a new one above.
                  </p>
                )}

                {usernameSuggestions.length > 0 && (
                  <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
                    <div className="text-[11px] font-bold text-amber-900">
                      Available alternatives you can pick:
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {usernameSuggestions.map((sugg) => (
                        <button
                          key={sugg}
                          type="button"
                          onClick={() => setUsernameInput(sugg)}
                          className="px-3 py-1 rounded-lg bg-white border border-amber-300 text-xs font-bold text-gray-800 hover:bg-amber-100 transition cursor-pointer"
                        >
                          @{sugg}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(3)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Text Size</span>
                </button>
                <button
                  type="submit"
                  disabled={
                    isSaving ||
                    usernameStatus === 'checking' ||
                    usernameStatus === 'taken' ||
                    usernameStatus === 'invalid'
                  }
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>Confirm Username</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>
          )}

          {/* STEP 5: SELECT PROFILE PHOTO OR SKIP */}
          {step === 5 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <Camera className="w-4 h-4" />
                  <span>Step 5 • Profile Photo</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  Add a Profile Photo
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  Help buyers and sellers recognize <strong className="text-gray-800">@{currentUser.username}</strong>, or skip for now.
                </p>
              </div>

              <div className="flex flex-col items-center justify-center py-4 gap-4 bg-gray-50 border border-gray-200 rounded-2xl p-6">
                <div className="relative">
                  <img
                    src={photoPreviewUrl || currentUser.avatarUrl || `https://i.pravatar.cc/150?u=${currentUser.id}`}
                    alt="Profile preview"
                    className="w-28 h-28 rounded-full object-cover border-4 border-white dark:border-slate-800 shadow-md bg-gray-200 dark:bg-slate-800"
                  />
                  {isUploadingPhoto && (
                    <div className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center">
                      <Loader2 className="w-6 h-6 text-white animate-spin" />
                    </div>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoFileChange}
                  className="hidden"
                />

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={isUploadingPhoto || isSaving}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2.5 rounded-xl bg-white border border-gray-300 hover:border-red-400 text-gray-800 font-bold text-xs flex items-center gap-2 shadow-2xs transition cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4 text-red-600" />
                    <span>{isUploadingPhoto ? 'Uploading...' : 'Upload Photo from Device'}</span>
                  </button>
                </div>

                {photoError && (
                  <p className="text-xs text-rose-600 font-semibold text-center">{photoError}</p>
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(4)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <div className="flex items-center gap-2.5 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={isSaving || isUploadingPhoto}
                    onClick={() => handleSavePhotoStep(true)}
                    className="flex-1 sm:flex-none px-5 py-3 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 font-bold text-xs sm:text-sm transition cursor-pointer"
                  >
                    Skip
                  </button>
                  <button
                    type="button"
                    disabled={isSaving || isUploadingPhoto}
                    onClick={() => handleSavePhotoStep(false)}
                    className="flex-1 sm:flex-none px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs sm:text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                  >
                    {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    <span>Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STEP 6: ID VERIFICATION REQUIRED (SKIP OR VERIFY) */}
          {step === 6 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Step 6 • Identity Compliance</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  ID Verification Required
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  To protect buyers and sellers on Auksion, mobile OTP and Government ID verification (PAN / National ID) are required before placing bids or listing vehicles.
                </p>
              </div>

              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-5 space-y-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                      currentUser.isVerified
                        ? 'bg-emerald-100 text-emerald-600'
                        : currentUser.verificationStatus === 'pending'
                        ? 'bg-amber-100 text-amber-600'
                        : 'bg-red-100 text-red-600'
                    }`}
                  >
                    {currentUser.isVerified ? (
                      <CheckCircle2 className="w-6 h-6" />
                    ) : currentUser.verificationStatus === 'pending' ? (
                      <Clock className="w-6 h-6" />
                    ) : (
                      <ShieldCheck className="w-6 h-6" />
                    )}
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-gray-900">
                      {currentUser.isVerified
                        ? 'Identity Verified'
                        : currentUser.verificationStatus === 'pending'
                        ? 'Verification Submitted — Under Review'
                        : 'Complete 2-Step Verification'}
                    </div>
                    <p className="text-xs text-gray-600 leading-relaxed">
                      {currentUser.isVerified
                        ? 'Your account is fully verified for live auctions, direct purchases, and vehicle listings.'
                        : currentUser.verificationStatus === 'pending'
                        ? 'Your documents have been submitted to Auksion Compliance. You can continue setup and start browsing.'
                        : 'Verify your phone via OTP and upload your PAN Card or National ID now, or skip and verify later from Settings.'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div className="bg-white border border-gray-200 rounded-xl p-3 flex items-center gap-2.5">
                    <Lock className="w-4 h-4 text-red-600 shrink-0" />
                    <span className="text-gray-700 font-medium">Encrypted PII stored securely in private KYC vault</span>
                  </div>
                  <div className="bg-white border border-gray-200 rounded-xl p-3 flex items-center gap-2.5">
                    <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="text-gray-700 font-medium">Unlocks bidding, buying & selling badges</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(5)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <div className="flex items-center gap-2.5 w-full sm:w-auto">
                  {!(currentUser.isVerified || currentUser.verificationStatus === 'pending') ? (
                    <>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={handleAdvanceFromVerification}
                        className="flex-1 sm:flex-none px-5 py-3 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 font-bold text-xs sm:text-sm transition cursor-pointer"
                      >
                        Skip for Now
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={onOpenVerification}
                        className="flex-1 sm:flex-none px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs sm:text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>Verify Now</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={handleAdvanceFromVerification}
                      className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer"
                    >
                      <span>Continue to Find People</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 7: FIND PEOPLE */}
          {step === 7 && (
            <div className="space-y-5 animate-fade-in">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 uppercase tracking-wider mb-1">
                  <Users className="w-4 h-4" />
                  <span>Step 7 • Community Discovery</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-gray-900">
                  Find People on Auksion
                </h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1">
                  Subscribe to verified collectors, sellers, and automotive enthusiasts to stay updated on their listings.
                </p>
              </div>

              {/* Search Box */}
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={peopleSearch}
                  onChange={(e) => setPeopleSearch(e.target.value)}
                  placeholder="Search people by @username or name..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-300 bg-white text-sm text-gray-900 outline-none focus:border-red-400 focus:ring-4 focus:ring-red-100 transition"
                />
              </div>

              {/* Directory List */}
              <div className="border border-gray-200 rounded-2xl bg-gray-50/70 max-h-[300px] overflow-y-auto divide-y divide-gray-200">
                {isLoadingPeople && filteredPeople.length === 0 ? (
                  <div className="p-8 text-center text-xs text-gray-500 flex flex-col items-center gap-2">
                    <Loader2 className="w-5 h-5 animate-spin text-red-600" />
                    <span>Loading Auksion members...</span>
                  </div>
                ) : filteredPeople.length === 0 ? (
                  <div className="p-8 text-center text-xs text-gray-500">
                    {peopleSearch.trim()
                      ? `No members found matching "${peopleSearch.trim()}".`
                      : 'You are one of the first members here! Finish setup to explore auctions.'}
                  </div>
                ) : (
                  filteredPeople.map((person) => {
                    const isFollowing = (currentUser.followingIds || []).includes(person.id);
                    return (
                      <div
                        key={person.id}
                        className="p-3.5 bg-white hover:bg-gray-50 transition flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={person.avatarUrl || `https://i.pravatar.cc/150?u=${person.id}`}
                            alt={person.username}
                            className="w-10 h-10 rounded-full object-cover border border-gray-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs sm:text-sm font-bold text-gray-900 truncate">
                                {person.fullName || person.username}
                              </span>
                              {person.isVerified && (
                                <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                              )}
                            </div>
                            <div className="text-[11px] text-gray-500 truncate">
                              @{person.username} • {person.followers || 0} subscribers
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isFollowLoading}
                          onClick={() => onFollowToggle(person)}
                          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                            isFollowing
                              ? 'bg-gray-100 text-gray-800 border border-gray-300 hover:bg-gray-200'
                              : 'bg-red-600 text-white hover:bg-red-700 shadow-2xs'
                          }`}
                        >
                          {isFollowing ? 'Subscribed' : 'Subscribe'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setStep(6)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-bold text-xs hover:bg-gray-100 transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleFinishOnboarding}
                  className="w-full sm:w-auto px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  <span>Finish & Enter Auksion</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
