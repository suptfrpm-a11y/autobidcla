import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  X,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  CreditCard,
  IdCard,
  Camera,
  FileText,
  Lock,
  Check,
  Send,
  Sparkles,
  Pencil,
  Copy,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import { User, VerificationRequest, IdDocumentType } from '../types';

declare global {
  interface Window {
    phoneEmailListener?: ((userObj: { user_json_url?: string }) => void) | null;
  }
}
import {
  auth,
  db,
  doc,
  setDoc,
  updateDoc,
  collection,
  onSnapshot,
  query,
  where,
} from '../firebase';
import { saveWorkflowDraft, getWorkflowDraft, clearWorkflowDraft } from '../utils/cookieManager';
import { authFetch } from '../utils/apiClient';
import { uploadDataUrlToStorage } from '../utils/storageUpload';

export interface IdentityVerificationModalProps {
  currentUser: User;
  isOpen?: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  onVerificationSubmitted?: () => void;
  gateReason?: 'bid' | 'sell' | 'event' | 'general';
}

export const IdentityVerificationModal: React.FC<IdentityVerificationModalProps> = ({
  currentUser,
  isOpen = true,
  onClose,
  onSuccess,
  onVerificationSubmitted,
  gateReason = 'general',
}) => {
  const [activeStep, setActiveStep] = useState<1 | 2>(
    (currentUser.phoneVerified && currentUser.phoneNumber) ||
      (currentUser.telegramVerified && currentUser.telegramUsername)
      ? 2
      : 1
  );

  const [isRestored, setIsRestored] = useState(false);
  const [verificationMethodTab, setVerificationMethodTab] = useState<
    'phone_email' | 'telegram'
  >(
    currentUser.telegramVerified && !currentUser.phoneVerified
      ? 'telegram'
      : 'phone_email'
  );

  const [phone, setPhone] = useState(currentUser.phoneNumber || '');
  const [isPhoneVerified, setIsPhoneVerified] = useState(
    Boolean(currentUser.phoneVerified && currentUser.phoneNumber)
  );
  const [phoneVerifiedAt, setPhoneVerifiedAt] = useState<number | undefined>(
    currentUser.phoneVerifiedAt
  );
  const [phoneVerificationMethod, setPhoneVerificationMethod] = useState<
    'phone_email_otp' | 'firebase_otp' | string | undefined
  >(currentUser.phoneVerificationMethod);

  // Phone.Email SMS OTP Verification State
  const [phoneEmailClientId, setPhoneEmailClientId] = useState('17933325288218278988');
  const [phoneEmailButtonConfig, setPhoneEmailButtonConfig] = useState<{
    buttonText: string;
    buttonColor: string;
    buttonTextColor: string;
    borderRadius: string;
  }>({
    buttonText: 'Sign in With Phone',
    buttonColor: '#02BD7E',
    buttonTextColor: '#ffffff',
    borderRadius: '6',
  });
  const [phoneEmailFirstName, setPhoneEmailFirstName] = useState(
    currentUser.phoneEmailData?.firstName || ''
  );
  const [phoneEmailLastName, setPhoneEmailLastName] = useState(
    currentUser.phoneEmailData?.lastName || ''
  );
  const [isPhoneEmailVerifying, setIsPhoneEmailVerifying] = useState(false);
  const [phoneEmailAwaitingCallback, setPhoneEmailAwaitingCallback] = useState(false);
  const [phoneEmailWidgetKey, setPhoneEmailWidgetKey] = useState(0);
  const lastHandledPhoneEmailUrlRef = useRef<string>('');

  // Telegram Bot Verification State (@Auksion_store_bot)
  const [telegramBotUsername, setTelegramBotUsername] = useState('Auksion_store_bot');
  const [telegramBotConfigured, setTelegramBotConfigured] = useState<boolean | null>(null);
  const [isTelegramVerified, setIsTelegramVerified] = useState(
    Boolean(currentUser.telegramVerified && currentUser.telegramUsername)
  );
  const [telegramUsername, setTelegramUsername] = useState(currentUser.telegramUsername || '');
  const [telegramUserId, setTelegramUserId] = useState(currentUser.telegramUserId || '');
  const [telegramVerifiedAt, setTelegramVerifiedAt] = useState<number | undefined>(
    currentUser.telegramVerifiedAt
  );
  const [telegramChallenge, setTelegramChallenge] = useState<{
    challengeToken: string;
    botUsername: string;
    startCommand: string;
    deepLinkUrl: string;
    expiresAt: number;
  } | null>(null);
  const [isStartingTelegram, setIsStartingTelegram] = useState(false);
  const [isCheckingTelegram, setIsCheckingTelegram] = useState(false);
  const [telegramInputHandle, setTelegramInputHandle] = useState(
    (currentUser.telegramUsername || '').replace(/^@/, '')
  );
  const [telegramCopied, setTelegramCopied] = useState(false);
  const [telegramSharedCount, setTelegramSharedCount] = useState<number>(1);
  const [telegramPendingNotice, setTelegramPendingNotice] = useState('');

  const isStep1Verified = isPhoneVerified || isTelegramVerified;

  const [docType, setDocType] = useState<'pan_card' | 'national_id'>('pan_card');
  const [docScanPhase, setDocScanPhase] = useState<'upload' | 'review'>('upload');
  const [isEditingExtracted, setIsEditingExtracted] = useState(false);
  const [scanResult, setScanResult] = useState<{
    confidenceScore: number;
    notes: string;
    aiAvailable: boolean;
    detectedDocumentType: string;
    wasAutoSwitchedFrom?: string;
  } | null>(null);
  const [fullName, setFullName] = useState('');
  const [dob, setDob] = useState('');

  // PAN Card State
  const [panNumber, setPanNumber] = useState('');
  const [panImage, setPanImage] = useState<string | null>(null);

  // National ID State
  const [nationalIdType, setNationalIdType] = useState<
    'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License'
  >('Aadhaar Card');
  const [nationalIdNumber, setNationalIdNumber] = useState('');
  const [nationalIdFront, setNationalIdFront] = useState<string | null>(null);
  const [nationalIdBack, setNationalIdBack] = useState<string | null>(null);

  // Existing Request & UI State
  const [existingRequest, setExistingRequest] = useState<VerificationRequest | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [aiScanning, setAiScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isReSubmitting, setIsReSubmitting] = useState(false);

  // Auto-Restore Draft from Cookies / LocalStorage on mount
  useEffect(() => {
    const draft = getWorkflowDraft<any>('kyc_verification');
    if (draft && draft.data) {
      if (draft.step) setActiveStep(draft.step as 1 | 2);
      if (draft.data.phone && !currentUser.phoneNumber) setPhone(draft.data.phone);
      if (draft.data.docType === 'pan_card' || draft.data.docType === 'national_id') {
        setDocType(draft.data.docType);
      }
      if (draft.data.docScanPhase === 'review' && (draft.data.panImage || draft.data.nationalIdFront)) {
        setDocScanPhase('review');
      }
      if (draft.data.fullName) setFullName(draft.data.fullName);
      if (draft.data.dob) setDob(draft.data.dob);
      if (draft.data.panNumber) setPanNumber(draft.data.panNumber);
      if (
        draft.data.nationalIdType === 'Aadhaar Card' ||
        draft.data.nationalIdType === 'Voter ID' ||
        draft.data.nationalIdType === 'Passport' ||
        draft.data.nationalIdType === 'Driving License'
      ) {
        setNationalIdType(draft.data.nationalIdType);
      }
      if (draft.data.nationalIdNumber) setNationalIdNumber(draft.data.nationalIdNumber);
      if (draft.data.panImage) setPanImage(draft.data.panImage);
      if (draft.data.nationalIdFront) setNationalIdFront(draft.data.nationalIdFront);
      if (draft.data.nationalIdBack) setNationalIdBack(draft.data.nationalIdBack);
      if (draft.data.scanResult) setScanResult(draft.data.scanResult);
      setIsRestored(true);
    }
  }, []);

  // Continuous Auto-Save to Cookies & Storage on change
  useEffect(() => {
    if (successMsg) return;
    const hasData = Boolean(
      phone ||
        fullName ||
        panNumber ||
        nationalIdNumber ||
        panImage ||
        nationalIdFront ||
        activeStep === 2
    );
    if (!hasData) return;

    saveWorkflowDraft('kyc_verification', activeStep, {
      phone,
      docType,
      docScanPhase,
      fullName,
      dob,
      panNumber,
      nationalIdType,
      nationalIdNumber,
      panImage,
      nationalIdFront,
      nationalIdBack,
      scanResult,
    });
  }, [
    activeStep,
    phone,
    docType,
    docScanPhase,
    fullName,
    dob,
    panNumber,
    nationalIdType,
    nationalIdNumber,
    panImage,
    nationalIdFront,
    nationalIdBack,
    scanResult,
    successMsg,
  ]);

  const handleDiscardVerificationDraft = () => {
    clearWorkflowDraft('kyc_verification');
    setIsRestored(false);
    setDocScanPhase('upload');
    setIsEditingExtracted(false);
    setScanResult(null);
    setFullName('');
    setDob('');
    setPanNumber('');
    setPanImage(null);
    setNationalIdNumber('');
    setNationalIdFront(null);
    setNationalIdBack(null);
    if (!currentUser.phoneVerified && !currentUser.telegramVerified) {
      setActiveStep(1);
    }
  };

  useEffect(() => {
    if (currentUser.phoneVerified && currentUser.phoneNumber) {
      setIsPhoneVerified(true);
      setPhone(currentUser.phoneNumber);
      setPhoneVerifiedAt(currentUser.phoneVerifiedAt);
    }
  }, [currentUser.phoneVerified, currentUser.phoneNumber, currentUser.phoneVerifiedAt]);

  const handlePhoneEmailVerificationCallback = async (userJsonUrl: string) => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!auth.currentUser) {
      setErrorMsg('You must be signed in to verify your phone number.');
      return;
    }

    setIsPhoneEmailVerifying(true);
    try {
      const res = await authFetch('/api/phone-email/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userJsonUrl }),
      });
      const rawText = await res.text().catch(() => '');
      let data: any = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok || !data.success) {
        throw new Error(
          data.error || `Unable to verify SMS OTP result (HTTP ${res.status}).`
        );
      }

      const verifiedPhoneStr = data.phoneNumber || data.phoneEmailData?.fullPhoneNumber || '';
      setIsPhoneVerified(true);
      if (verifiedPhoneStr) {
        setPhone(verifiedPhoneStr);
      }
      setPhoneVerifiedAt(data.phoneVerifiedAt || Date.now());
      setPhoneVerificationMethod('phone_email_otp');
      setPhoneEmailFirstName(data.phoneEmailData?.firstName || '');
      setPhoneEmailLastName(data.phoneEmailData?.lastName || '');
      setSuccessMsg(
        `Mobile number ${verifiedPhoneStr} verified via SMS OTP (Phone.Email). Click Proceed to Step 2 when ready.`
      );
    } catch (err: any) {
      setErrorMsg(
        err?.message || 'Unable to verify Phone.Email SMS OTP response. Please try again.'
      );
    } finally {
      setIsPhoneEmailVerifying(false);
    }
  };

  const handlePhoneEmailCallbackRef = useRef(handlePhoneEmailVerificationCallback);
  handlePhoneEmailCallbackRef.current = handlePhoneEmailVerificationCallback;

  // Fetch Phone.Email button styling config safely without eval() or cross-origin script errors
  useEffect(() => {
    if (isOpen === false || activeStep !== 1 || verificationMethodTab !== 'phone_email') {
      return;
    }
    let cancelled = false;
    const formData = new FormData();
    formData.append('client_id', phoneEmailClientId);

    fetch('https://auth.phone.email/get-signin-button-config', {
      method: 'POST',
      body: formData,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => {
        if (cancelled || !cfg) return;
        setPhoneEmailButtonConfig({
          buttonText:
            typeof cfg.button_text === 'string' && cfg.button_text.trim()
              ? cfg.button_text.trim()
              : 'Sign in With Phone',
          buttonColor:
            typeof cfg.button_color === 'string' && cfg.button_color.trim()
              ? cfg.button_color.trim()
              : '#02BD7E',
          buttonTextColor:
            typeof cfg.button_text_color === 'string' && cfg.button_text_color.trim()
              ? cfg.button_text_color.trim()
              : '#ffffff',
          borderRadius:
            typeof cfg.button_border_radius === 'string' || typeof cfg.button_border_radius === 'number'
              ? String(cfg.button_border_radius)
              : '6',
        });
      })
      .catch(() => {
        // Fallback to default Phone.Email button styles silently
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, activeStep, verificationMethodTab, phoneEmailClientId, phoneEmailWidgetKey]);

  // Listen cleanly for Phone.Email auth window postMessage & global listener
  useEffect(() => {
    const isListening =
      isOpen !== false &&
      activeStep === 1 &&
      verificationMethodTab === 'phone_email' &&
      !(isPhoneVerified && phoneVerificationMethod === 'phone_email_otp');

    if (!isListening) {
      window.phoneEmailListener = null;
      return;
    }

    const triggerVerify = (rawUrl?: string) => {
      const cleanUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
      if (!cleanUrl) {
        setErrorMsg('Phone.Email did not return a verification payload URL. Please try again.');
        return;
      }
      if (lastHandledPhoneEmailUrlRef.current === cleanUrl) return;
      lastHandledPhoneEmailUrlRef.current = cleanUrl;
      setPhoneEmailAwaitingCallback(false);
      void handlePhoneEmailCallbackRef.current(cleanUrl);
    };

    window.phoneEmailListener = (userObj: { user_json_url?: string }) => {
      triggerVerify(userObj?.user_json_url);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://auth.phone.email') return;
      const payload = event.data;
      if (payload && String(payload.flag_phone) === '1' && typeof payload.user_json_url === 'string') {
        triggerVerify(payload.user_json_url);
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.phoneEmailListener = null;
    };
  }, [
    isOpen,
    activeStep,
    verificationMethodTab,
    isPhoneVerified,
    phoneVerificationMethod,
    phoneEmailWidgetKey,
  ]);

  useEffect(() => {
    if (!currentUser?.id) return;
    const q = query(collection(db, 'verifications'), where('userId', '==', currentUser.id));
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        if (!snapshot.empty) {
          const docData = snapshot.docs[0].data() as VerificationRequest;
          setExistingRequest({ id: snapshot.docs[0].id, ...docData });
          if (docData.phoneVerified && docData.phoneNumber) {
            setIsPhoneVerified(true);
            setPhone(docData.phoneNumber);
            if (docData.phoneVerifiedAt) setPhoneVerifiedAt(docData.phoneVerifiedAt);
            if (docData.phoneVerificationMethod) setPhoneVerificationMethod(docData.phoneVerificationMethod);
            if (docData.phoneEmailData?.firstName) setPhoneEmailFirstName(docData.phoneEmailData.firstName);
            if (docData.phoneEmailData?.lastName) setPhoneEmailLastName(docData.phoneEmailData.lastName);
          }
          if (docData.telegramVerified && docData.telegramUsername) {
            setIsTelegramVerified(true);
            setTelegramUsername(docData.telegramUsername);
            if (docData.telegramUserId) setTelegramUserId(docData.telegramUserId);
            if (docData.telegramVerifiedAt) setTelegramVerifiedAt(docData.telegramVerifiedAt);
          }
        } else {
          setExistingRequest(null);
        }
      },
      (err) => console.error('Error listening to verification request:', err)
    );
    return () => unsub();
  }, [currentUser?.id]);

  // Fetch Phone.Email OTP and Telegram Bot configuration and existing server status
  useEffect(() => {
    if (!currentUser?.id || isOpen === false) return;
    let cancelled = false;

    authFetch('/api/phone-email/status')
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        const returnedClientId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
        if (returnedClientId && returnedClientId !== '15695407177920574360') {
          setPhoneEmailClientId(returnedClientId);
        }
        if (data.verified && data.phoneNumber) {
          setIsPhoneVerified(true);
          setPhone(data.phoneNumber);
          if (data.phoneVerifiedAt) setPhoneVerifiedAt(data.phoneVerifiedAt);
          if (data.phoneVerificationMethod) setPhoneVerificationMethod(data.phoneVerificationMethod);
          if (data.phoneEmailData?.firstName) setPhoneEmailFirstName(data.phoneEmailData.firstName);
          if (data.phoneEmailData?.lastName) setPhoneEmailLastName(data.phoneEmailData.lastName);
        }
      })
      .catch(() => {});

    authFetch('/api/telegram/status')
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        setTelegramBotConfigured(Boolean(data.configured));
        if (data.botUsername) setTelegramBotUsername(data.botUsername);
        if (data.verified && data.telegramUsername) {
          setIsTelegramVerified(true);
          setTelegramUsername(data.telegramUsername);
          setTelegramInputHandle(String(data.telegramUsername).replace(/^@/, ''));
          setTelegramUserId(data.telegramUserId || '');
          setTelegramVerifiedAt(data.telegramVerifiedAt || Date.now());
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, isOpen]);

  const handleStartTelegramVerification = async (silent = false, overrideHandle?: string) => {
    if (!silent) {
      setErrorMsg('');
      setSuccessMsg('');
    }
    setTelegramPendingNotice('');
    setTelegramCopied(false);
    const cleanHandle = (overrideHandle ?? telegramInputHandle).trim().replace(/^@/, '');
    setIsStartingTelegram(true);
    try {
      const res = await authFetch('/api/telegram/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanHandle ? { telegramUsername: cleanHandle } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (data.code === 'TELEGRAM_NOT_CONFIGURED') {
          setTelegramBotConfigured(false);
        }
        throw new Error(data.error || 'Could not start Telegram verification session.');
      }
      setTelegramBotConfigured(true);
      if (data.botUsername) setTelegramBotUsername(data.botUsername);
      setTelegramChallenge({
        challengeToken: data.challengeToken,
        botUsername: data.botUsername || telegramBotUsername,
        startCommand: data.startCommand,
        deepLinkUrl: data.deepLinkUrl,
        expiresAt: data.expiresAt,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to generate Telegram verification link.');
    } finally {
      setIsStartingTelegram(false);
    }
  };

  const handleCheckTelegramVerification = async (manual = false) => {
    if (!telegramChallenge?.challengeToken) return;
    if (manual) {
      setIsCheckingTelegram(true);
      setErrorMsg('');
      setTelegramPendingNotice('');
    }
    try {
      const res = await authFetch('/api/telegram/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: telegramChallenge.challengeToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (data.code === 'TELEGRAM_NOT_CONFIGURED') {
          setTelegramBotConfigured(false);
        }
        if (manual || data.error) {
          setErrorMsg(
            data.error || 'Unable to check Telegram verification status right now. Please try again.'
          );
        }
        return;
      }
      if (data.verified) {
        const verifiedHandle = data.telegramUsername || 'verified_user';
        setIsTelegramVerified(true);
        setTelegramUsername(verifiedHandle);
        setTelegramInputHandle(verifiedHandle.replace(/^@/, ''));
        setTelegramUserId(data.telegramUserId || '');
        setTelegramVerifiedAt(data.telegramVerifiedAt || Date.now());
        setTelegramSharedCount(Math.max(1, Number(data.sharedAccountsCount || 1)));
        setTelegramChallenge(null);
        setTelegramPendingNotice('');
        setErrorMsg('');
        setSuccessMsg(
          `Telegram account @${verifiedHandle} verified successfully via @${telegramBotUsername}.`
        );
        setTimeout(() => {
          setActiveStep(2);
          setSuccessMsg('');
        }, 700);
        return;
      }
      if (data.mismatchError) {
        setTelegramPendingNotice('');
        setErrorMsg(data.mismatchError);
        return;
      }
      if (data.webhookConflict || data.expired || data.error) {
        setTelegramPendingNotice('');
        setErrorMsg(data.error || 'Telegram session expired. Please try again.');
        if (data.expired) setTelegramChallenge(null);
        return;
      }
      if (manual) {
        setTelegramPendingNotice(
          `Waiting for your /start confirmation in @${telegramChallenge.botUsername || telegramBotUsername}. Tap Start in Telegram, then click Check Verification Now.`
        );
      }
    } catch {
      if (manual) {
        setErrorMsg('Network issue checking Telegram status. Please try again.');
      }
    } finally {
      if (manual) {
        setIsCheckingTelegram(false);
      }
    }
  };

  const handleCopyTelegramCommand = async () => {
    if (!telegramChallenge?.startCommand) return;
    try {
      await navigator.clipboard.writeText(telegramChallenge.startCommand);
      setTelegramCopied(true);
      setTimeout(() => setTelegramCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  // Automatically prepare the Telegram /start deep link when Telegram verification is selected
  useEffect(() => {
    if (
      isOpen === false ||
      activeStep !== 1 ||
      verificationMethodTab !== 'telegram' ||
      isTelegramVerified ||
      telegramChallenge ||
      isStartingTelegram ||
      telegramBotConfigured === false ||
      errorMsg
    ) {
      return;
    }
    void handleStartTelegramVerification(true);
  }, [
    isOpen,
    activeStep,
    verificationMethodTab,
    isTelegramVerified,
    telegramChallenge,
    isStartingTelegram,
    telegramBotConfigured,
    errorMsg,
  ]);

  // Check Telegram verification immediately when window regains focus/visibility, plus 3-minute safety interval
  useEffect(() => {
    if (
      isOpen === false ||
      activeStep !== 1 ||
      verificationMethodTab !== 'telegram' ||
      isTelegramVerified ||
      !telegramChallenge?.challengeToken
    ) {
      return;
    }
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void handleCheckTelegramVerification(false);
    }, 180000);
    const onFocus = () => {
      void handleCheckTelegramVerification(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void handleCheckTelegramVerification(false);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    isOpen,
    activeStep,
    verificationMethodTab,
    isTelegramVerified,
    telegramChallenge?.challengeToken,
  ]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (isOpen === false) return null;

  const runGroqDocumentScan = async (params: {
    targetDocType: 'pan_card' | 'national_id';
    idSubType?: 'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License';
    frontImg: string;
    backImg?: string | null;
  }) => {
    setErrorMsg('');
    setSuccessMsg('');
    setAiScanning(true);
    const selectedLabel =
      params.targetDocType === 'pan_card' ? 'PAN Card' : params.idSubType || nationalIdType;

    try {
      const res = await authFetch('/api/scan-id-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentType: params.targetDocType,
          nationalIdType: params.idSubType || nationalIdType,
          frontImageBase64: params.frontImg,
          ...(params.backImg ? { backImageBase64: params.backImg } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not analyze document with Groq AI.');
      }

      if (data.isValidDocument === false) {
        setErrorMsg(
          'This photo does not appear to be a valid PAN Card, Aadhaar Card, Voter ID, Passport, or Driving License. Please upload a clear photo of your ID.'
        );
        setDocScanPhase('upload');
        return;
      }

      const detectedCategory: 'pan_card' | 'national_id' =
        data.detectedCategory === 'pan_card' || data.detectedCategory === 'national_id'
          ? data.detectedCategory
          : params.targetDocType;
      const detectedSubType = data.detectedNationalIdType as
        | 'Aadhaar Card'
        | 'Voter ID'
        | 'Passport'
        | 'Driving License'
        | undefined;
      const detectedLabel = String(
        data.detectedDocumentType ||
          (detectedCategory === 'pan_card' ? 'PAN Card' : detectedSubType || selectedLabel)
      );

      const extracted = data.extracted || {};
      const scannedName = String(extracted.fullName || '').trim();
      const scannedNumber = String(extracted.idNumber || '').trim().toUpperCase();
      const scannedDob = String(extracted.dob || '').trim();

      setFullName(scannedName);
      setDob(scannedDob);

      if (detectedCategory === 'pan_card') {
        setDocType('pan_card');
        setPanImage(params.frontImg);
        if (params.targetDocType === 'national_id') {
          setNationalIdFront(null);
          setNationalIdBack(null);
        }
        setPanNumber(scannedNumber);
        setNationalIdNumber('');
      } else {
        setDocType('national_id');
        if (detectedSubType) {
          setNationalIdType(detectedSubType);
        } else if (params.idSubType) {
          setNationalIdType(params.idSubType);
        }
        setNationalIdFront(params.frontImg);
        if (params.backImg) {
          setNationalIdBack(params.backImg);
        }
        if (params.targetDocType === 'pan_card') {
          setPanImage(null);
        }
        setNationalIdNumber(scannedNumber);
        setPanNumber('');
      }

      const wasSwitched = detectedLabel !== selectedLabel ? selectedLabel : undefined;

      setScanResult({
        confidenceScore: Number(data.confidenceScore || 0),
        notes: String(data.notes || `Groq AI identified this as ${detectedLabel}.`),
        aiAvailable: data.aiAvailable !== false,
        detectedDocumentType: detectedLabel,
        wasAutoSwitchedFrom: wasSwitched,
      });

      // Open editing automatically only if any required field wasn't readable; otherwise show confirmation first
      setIsEditingExtracted(!scannedName || !scannedNumber || data.aiAvailable === false);
      setDocScanPhase('review');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to scan document right now. Please enter details below.');
      setIsEditingExtracted(true);
      setDocScanPhase('review');
    } finally {
      setAiScanning(false);
    }
  };

  const handleFileChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (val: string) => void,
    onCompressed?: (compressed: string) => void
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg('File size exceeds 8MB. Please select a smaller photo or document.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = 900;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.72);
        setter(compressedBase64);
        if (onCompressed) {
          onCompressed(compressedBase64);
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const validateInputs = () => {
    if (!isStep1Verified) {
      setErrorMsg(
        'Please verify your Mobile Number (SMS OTP) or Telegram account in Step 1 before submitting identity documents.'
      );
      setActiveStep(1);
      return false;
    }

    if (!fullName.trim()) {
      setIsEditingExtracted(true);
      setErrorMsg('Full legal name is required. Click Edit Details to fill or correct your name.');
      return false;
    }

    if (docType === 'pan_card') {
      const cleanPan = panNumber.trim().toUpperCase();
      const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
      if (!panRegex.test(cleanPan)) {
        setIsEditingExtracted(true);
        setErrorMsg(
          'Invalid PAN Card format (expected 10 characters, e.g. ABCDE1234F). Please review or edit the PAN number.'
        );
        return false;
      }
      if (!panImage && !existingRequest?.panCardPhotoUrl) {
        setDocScanPhase('upload');
        setErrorMsg('Please upload a clear photograph of your PAN Card.');
        return false;
      }
    }

    if (docType === 'national_id') {
      if (!nationalIdNumber.trim() || nationalIdNumber.trim().length < 4) {
        setIsEditingExtracted(true);
        setErrorMsg(`Please confirm or enter a valid ${nationalIdType} number.`);
        return false;
      }
      if (!nationalIdFront && !existingRequest?.nationalIdPhotoUrl) {
        setDocScanPhase('upload');
        setErrorMsg(`Please upload the front photo of your ${nationalIdType}.`);
        return false;
      }
    }

    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');

    if (!validateInputs()) return;

    setIsSubmitting(true);

    try {
      const eligibilityRes = await authFetch('/api/verifications/check-id-eligibility', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          panNumber: docType === 'pan_card' ? panNumber.trim().toUpperCase() : '',
          nationalIdNumber: docType === 'national_id' ? nationalIdNumber.trim() : '',
        }),
      });
      const eligibilityData = await eligibilityRes.json().catch(() => ({}));
      if (!eligibilityRes.ok || eligibilityData?.success === false) {
        throw new Error(
          eligibilityData?.error ||
            'This government ID document is permanently blocked from AutoBid verification.'
        );
      }

      const reqId = existingRequest?.id || `verif_${currentUser.id}_${Date.now()}`;
      const needsPan = docType === 'pan_card';
      const needsNationalId = docType === 'national_id';

      const [panUrl, frontUrl, backUrl] = await Promise.all([
        needsPan && panImage
          ? uploadDataUrlToStorage(panImage, 'kyc', `${currentUser.id}/pan_${reqId}.jpg`)
          : Promise.resolve(undefined),
        needsNationalId && nationalIdFront
          ? uploadDataUrlToStorage(nationalIdFront, 'kyc', `${currentUser.id}/id_front_${reqId}.jpg`)
          : Promise.resolve(undefined),
        needsNationalId && nationalIdBack
          ? uploadDataUrlToStorage(nationalIdBack, 'kyc', `${currentUser.id}/id_back_${reqId}.jpg`)
          : Promise.resolve(undefined),
      ]);

      const verifiedPhone = isPhoneVerified ? (phone.trim() || currentUser.phoneNumber || '') : '';
      const verifiedAt = isPhoneVerified ? (phoneVerifiedAt || currentUser.phoneVerifiedAt || Date.now()) : undefined;
      const verificationMethod: 'phone' | 'telegram' | 'both' =
        isPhoneVerified && isTelegramVerified
          ? 'both'
          : isTelegramVerified
          ? 'telegram'
          : 'phone';

      const payload: Partial<VerificationRequest> = {
        id: reqId,
        userId: currentUser.id,
        username: currentUser.username,
        userEmail: currentUser.email || '',
        userFullName: fullName.trim(),
        verificationMethod,
        phoneNumber: verifiedPhone,
        phoneVerified: isPhoneVerified,
        ...(verifiedAt ? { phoneVerifiedAt: verifiedAt } : {}),
        ...(isPhoneVerified && phoneVerificationMethod
          ? { phoneVerificationMethod }
          : {}),
        ...(isTelegramVerified
          ? {
              telegramUsername: telegramUsername || currentUser.telegramUsername || '',
              telegramUserId: telegramUserId || currentUser.telegramUserId || '',
              telegramVerified: true,
              telegramVerifiedAt: telegramVerifiedAt || currentUser.telegramVerifiedAt || Date.now(),
            }
          : {}),
        documentType: docType as IdDocumentType,
        dob: dob || '',
        status: 'pending',
        submittedAt: Date.now(),
        aiValidationStatus: scanResult?.aiAvailable === false ? 'warning' : 'passed',
        aiConfidence: scanResult?.confidenceScore || 90,
        aiNotes:
          scanResult?.notes ||
          `Groq AI scanned ${docType === 'pan_card' ? 'PAN Card' : nationalIdType} and user confirmed details.`,
      };

      if (needsPan) {
        payload.panNumber = panNumber.trim().toUpperCase();
        payload.panCardName = fullName.trim();
        if (panUrl) {
          payload.panCardPhotoUrl = panUrl;
        }
      }

      if (needsNationalId) {
        payload.nationalIdType = nationalIdType;
        payload.nationalIdNumber = nationalIdNumber.trim();
        payload.nationalIdName = fullName.trim();
        if (frontUrl) {
          payload.nationalIdPhotoUrl = frontUrl;
        }
        if (backUrl) {
          payload.nationalIdBackPhotoUrl = backUrl;
        }
      }

      // Persist verification, private numbers, and user status in parallel
      await Promise.all([
        setDoc(doc(db, 'verifications', reqId), payload, { merge: true }),
        setDoc(
          doc(db, 'user_private', currentUser.id),
          {
            panNumber: payload.panNumber || currentUser.panNumber || '',
            nationalIdNumber: payload.nationalIdNumber || currentUser.nationalIdNumber || '',
            idDocumentType: docType,
          },
          { merge: true }
        ),
        updateDoc(doc(db, 'users', currentUser.id), {
          verificationStatus: 'pending',
        }),
      ]);

      const docTypeLabel = docType === 'pan_card' ? 'PAN Card' : nationalIdType;
      const notifyRes = await authFetch('/api/verifications/notify-submitted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docTypeLabel }),
      });
      if (notifyRes.status === 403) {
        const notifyData = await notifyRes.json().catch(() => ({}));
        throw new Error(notifyData?.error || 'This government ID document is blocked from AutoBid.');
      }

      setSuccessMsg(
        'Your identity verification details have been submitted successfully. AutoBid Admins and Verification Officers will review your documents shortly.'
      );
      clearWorkflowDraft('kyc_verification');
      setIsRestored(false);
      setIsReSubmitting(false);
      if (onSuccess) onSuccess();
      if (onVerificationSubmitted) onVerificationSubmitted();
    } catch (err: any) {
      console.error('Verification submit error:', err);
      setErrorMsg(err.message || 'Failed to submit verification request. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const getGateReasonTitle = () => {
    switch (gateReason) {
      case 'bid':
        return 'Verify Your Identity to Place Bids';
      case 'sell':
        return 'ID Verification Required to Sell Vehicles';
      case 'event':
        return 'Verified Identity Required for Live Events';
      default:
        return 'AutoBid Identity Verification (KYC)';
    }
  };

  const getGateReasonDescription = () => {
    switch (gateReason) {
      case 'bid':
        return 'To protect our buyers and sellers from unauthorized or fraudulent bidding, AutoBid requires a one-time PAN Card or National ID verification before placing bids.';
      case 'sell':
        return 'As an auction marketplace compliance requirement, all sellers must be authenticated with an official PAN Card or National ID before listing vehicles.';
      case 'event':
        return 'Live auction bidding and special auction event participation requires verified identity credentials.';
      default:
        return 'Verify your account using your PAN Card or National ID Card to unlock unlimited bidding, vehicle selling, and platform privileges.';
    }
  };

  if (currentUser.isVerified && !isReSubmitting) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="relative bg-white rounded-lg max-w-md w-full max-h-[85vh] flex flex-col p-6 shadow-md border border-gray-200 text-center overflow-y-auto">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute top-4 right-4 text-gray-500 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 rounded-lg w-8 h-8 flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="w-12 h-12 bg-green-50 border border-green-200 text-green-600 rounded-lg flex items-center justify-center mx-auto mb-3">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-green-50 border border-green-200 text-green-700 text-xs font-semibold uppercase tracking-wider mb-2 mx-auto">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Account Verified</span>
          </div>
          <h3 className="text-lg font-semibold text-gray-900 mb-2">Verified AutoBid Member</h3>
          <p className="text-xs text-gray-600 mb-4 leading-relaxed">
            Your official identity has been authenticated. You have unrestricted access to place bids, join live auctions, and list vehicles.
          </p>

          <div className="bg-gray-50 rounded-lg p-4 mb-5 text-left border border-gray-200 text-xs space-y-2">
            <div className="flex justify-between items-center py-1 border-b border-gray-200">
              <span className="text-gray-500">Account Holder:</span>
              <span className="font-semibold text-gray-900">{currentUser.fullName}</span>
            </div>
            {currentUser.phoneNumber && (
              <div className="flex justify-between items-center py-1 border-b border-gray-200">
                <span className="text-gray-500">Mobile Number:</span>
                <span className="tabular-nums font-semibold text-gray-900 flex items-center gap-1.5">
                  <span>{currentUser.phoneNumber}</span>
                  <span className="text-green-600 text-[11px]">
                    {currentUser.phoneVerificationMethod === 'phone_email_otp'
                      ? 'SMS OTP Verified'
                      : 'Mobile Verified'}
                  </span>
                </span>
              </div>
            )}
            {(currentUser.telegramUsername || existingRequest?.telegramUsername) && (
              <div className="flex justify-between items-center py-1 border-b border-gray-200">
                <span className="text-gray-500">Telegram:</span>
                <span className="font-semibold text-gray-900 flex items-center gap-1.5">
                  <span>@{currentUser.telegramUsername || existingRequest?.telegramUsername}</span>
                  <span className="text-sky-600 text-[11px]">Bot Verified</span>
                </span>
              </div>
            )}
            {currentUser.panNumber && (
              <div className="flex justify-between items-center py-1 border-b border-gray-200">
                <span className="text-gray-500">PAN Card:</span>
                <span className="tabular-nums font-semibold text-gray-900">
                  {currentUser.panNumber.substring(0, 3)}****{currentUser.panNumber.slice(-2)}
                </span>
              </div>
            )}
            {currentUser.nationalIdNumber && (
              <div className="flex justify-between items-center py-1 border-b border-gray-200">
                <span className="text-gray-500">National ID:</span>
                <span className="tabular-nums font-semibold text-gray-900">
                  {currentUser.nationalIdNumber.substring(0, 2)}****
                  {currentUser.nationalIdNumber.slice(-2)}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center py-1">
              <span className="text-gray-500">Bidding &amp; Selling:</span>
              <span className="font-semibold text-green-600">Active &amp; Authorized</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-colors text-sm"
          >
            Continue
          </button>
        </div>
      </div>
    );
  }

  if (currentUser.verificationStatus === 'pending' && !isReSubmitting) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="relative bg-white rounded-lg max-w-md w-full max-h-[85vh] flex flex-col p-6 shadow-md border border-gray-200 text-center overflow-y-auto">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute top-4 right-4 text-gray-500 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 rounded-lg w-8 h-8 flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="w-12 h-12 bg-gray-100 border border-gray-200 text-gray-700 rounded-lg flex items-center justify-center mx-auto mb-3">
            <Clock className="w-6 h-6" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-gray-100 border border-gray-200 text-gray-700 text-xs font-semibold uppercase tracking-wider mb-2 mx-auto">
            Verification Pending Review
          </div>
          <h3 className="text-lg font-semibold text-gray-900 mb-2">Review in Progress</h3>
          <p className="text-xs text-gray-600 mb-4 leading-relaxed">
            Your PAN Card / National ID verification documents have been received and are currently being reviewed by our Compliance team.
          </p>

          <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 text-left text-xs space-y-2 mb-5 text-gray-700">
            <div className="font-semibold text-gray-900 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-gray-500" />
              <span>Estimated review time: 15–30 Minutes</span>
            </div>
            {(currentUser.phoneNumber || existingRequest?.phoneNumber) && (
              <div className="text-xs text-gray-700 font-medium flex items-center justify-between py-1.5 border-t border-gray-200">
                <span className="text-gray-500">Verified Mobile:</span>
                <span className="tabular-nums font-semibold text-gray-900">
                  {currentUser.phoneNumber || existingRequest?.phoneNumber}{' '}
                  <span className="text-green-600">
                    {(currentUser.phoneVerificationMethod || existingRequest?.phoneVerificationMethod) === 'phone_email_otp'
                      ? '(SMS OTP Verified)'
                      : '(Mobile Verified)'}
                  </span>
                </span>
              </div>
            )}
            {(currentUser.telegramUsername || existingRequest?.telegramUsername) && (
              <div className="text-xs text-gray-700 font-medium flex items-center justify-between py-1.5 border-t border-gray-200">
                <span className="text-gray-500">Verified Telegram:</span>
                <span className="font-semibold text-gray-900">
                  @{currentUser.telegramUsername || existingRequest?.telegramUsername}{' '}
                  <span className="text-sky-600">(Telegram Verified)</span>
                </span>
              </div>
            )}
            <p className="text-gray-500 text-xs">
              Once approved, bidding, vehicle listing, and live auction access unlock automatically.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-colors text-sm"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => setIsReSubmitting(true)}
              className="text-xs text-gray-600 hover:text-gray-900 font-medium py-1.5"
            >
              Need to update details or upload a new photo?
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[100] overflow-y-auto flex items-start sm:items-center justify-center p-4 bg-black/50"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative bg-white rounded-lg max-w-lg w-full max-h-[90vh] sm:max-h-[85vh] flex flex-col shadow-md border border-gray-200 overflow-y-auto overscroll-contain my-auto">
        {/* Sticky Header */}
        <div className="sticky top-0 flex items-center justify-between px-4 py-3 border-b border-gray-200 bg-white shrink-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700 hover:text-gray-900 bg-gray-50 hover:bg-gray-100 px-3 py-1.5 rounded-lg transition-colors shrink-0 border border-gray-200 cursor-pointer"
              title="Go back and cancel verification"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-red-600 shrink-0" />
                <h2 className="text-sm font-semibold text-gray-900 truncate">
                  {getGateReasonTitle()}
                </h2>
              </div>
              <p className="text-xs text-gray-500 truncate">
                Official PAN &amp; National ID Verification
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel and close"
            className="w-8 h-8 rounded-lg bg-gray-50 hover:bg-gray-100 text-gray-500 hover:text-gray-900 flex items-center justify-center transition-colors shrink-0 ml-2 border border-gray-200 cursor-pointer"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <div className="p-4 sm:p-6 space-y-4 text-left text-sm flex-1">
          <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg text-xs text-gray-700 leading-relaxed">
            {getGateReasonDescription()}
          </div>

          {isRestored && !successMsg && (
            <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center justify-between gap-2 text-xs text-gray-800">
              <div className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-gray-600 shrink-0" />
                <div>
                  <p className="font-semibold leading-tight">Verification Draft Resumed</p>
                  <p className="text-gray-500">Auto-recovered so you don&apos;t have to restart.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDiscardVerificationDraft}
                className="text-xs font-medium text-gray-700 hover:text-red-600 bg-white border border-gray-200 px-2.5 py-1 rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                Reset Form
              </button>
            </div>
          )}

          {existingRequest?.status === 'rejected' && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-left">
              <div className="flex items-center gap-1.5 text-red-700 font-semibold text-xs mb-1">
                <AlertTriangle className="w-4 h-4" />
                <span>Previous Submission Rejected</span>
              </div>
              <p className="text-xs text-red-700">
                {existingRequest.rejectionReason ||
                  'The uploaded document was unreadable or details did not match. Please upload clearer photos and verify your details.'}
              </p>
            </div>
          )}

          {/* 2-Step Indicator */}
          <div className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-lg border border-gray-200">
            <button
              type="button"
              onClick={() => {
                setActiveStep(1);
                setErrorMsg('');
              }}
              className={`p-2.5 rounded-lg border flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                activeStep === 1
                  ? 'bg-white border-gray-200 shadow-xs text-gray-900'
                  : isStep1Verified
                  ? 'bg-green-50 border-green-200 text-green-900'
                  : 'bg-transparent border-transparent text-gray-600 hover:bg-white'
              }`}
            >
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center font-semibold text-xs shrink-0 ${
                  isStep1Verified
                    ? 'bg-green-600 text-white'
                    : activeStep === 1
                    ? 'bg-red-600 text-white'
                    : 'bg-gray-200 text-gray-700'
                }`}
              >
                {isStep1Verified ? <Check className="w-4 h-4" /> : '1'}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold leading-tight truncate">1. Mobile / Telegram</p>
                <p
                  className={`text-[11px] truncate ${
                    isStep1Verified ? 'text-green-700 font-medium' : 'text-gray-500'
                  }`}
                >
                  {isStep1Verified ? 'Verified' : 'Choose 1 method'}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!isStep1Verified) {
                  setErrorMsg(
                    'Please verify either your Mobile Number or Telegram account in Step 1 first.'
                  );
                  return;
                }
                setActiveStep(2);
                setErrorMsg('');
              }}
              className={`p-2.5 rounded-lg border flex items-center gap-2.5 text-left transition-colors ${
                activeStep === 2
                  ? 'bg-white border-gray-200 shadow-xs text-gray-900'
                  : isStep1Verified
                  ? 'bg-transparent border-transparent text-gray-700 hover:bg-white cursor-pointer'
                  : 'bg-transparent border-transparent opacity-60 cursor-not-allowed text-gray-400'
              }`}
            >
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center font-semibold text-xs shrink-0 ${
                  activeStep === 2
                    ? 'bg-red-600 text-white'
                    : isStep1Verified
                    ? 'bg-gray-700 text-white'
                    : 'bg-gray-200 text-gray-500'
                }`}
              >
                2
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold leading-tight truncate">2. Documents</p>
                <p className="text-[11px] text-gray-500 truncate">
                  {isStep1Verified ? 'PAN / National ID' : 'Finish Step 1'}
                </p>
              </div>
            </button>
          </div>

          {/* STEP 1: 2 VERIFICATION SYSTEMS (PHONE.EMAIL SMS OTP OR TELEGRAM BOT) */}
          {activeStep === 1 && (
            <div className="space-y-4">
              <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg text-xs space-y-2">
                <div className="font-semibold text-gray-900">
                  Step 1: Choose Verification Method
                </div>
                <p className="text-gray-600 leading-relaxed">
                  Verify your mobile number via <strong>SMS OTP (Phone.Email)</strong> or link your{' '}
                  <strong>Telegram Account (@{telegramBotUsername})</strong> before uploading identity documents.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setVerificationMethodTab('phone_email');
                      setErrorMsg('');
                      setSuccessMsg('');
                    }}
                    className={`p-2.5 rounded-lg border text-left transition-colors flex items-center gap-2 cursor-pointer ${
                      verificationMethodTab === 'phone_email'
                        ? 'bg-white border-indigo-500 text-gray-900 shadow-xs'
                        : 'bg-white/60 border-gray-200 text-gray-600 hover:bg-white'
                    }`}
                  >
                    <MessageSquare
                      className={`w-4 h-4 shrink-0 ${
                        verificationMethodTab === 'phone_email' ? 'text-indigo-600' : 'text-gray-500'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">SMS OTP</p>
                      <p className="text-[11px] text-gray-500 truncate">
                        {isPhoneVerified
                          ? 'Verified ✓'
                          : 'Phone.Email OTP'}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setVerificationMethodTab('telegram');
                      setErrorMsg('');
                      setSuccessMsg('');
                    }}
                    className={`p-2.5 rounded-lg border text-left transition-colors flex items-center gap-2 cursor-pointer ${
                      verificationMethodTab === 'telegram'
                        ? 'bg-white border-sky-500 text-gray-900 shadow-xs'
                        : 'bg-white/60 border-gray-200 text-gray-600 hover:bg-white'
                    }`}
                  >
                    <Send
                      className={`w-4 h-4 shrink-0 ${
                        verificationMethodTab === 'telegram' ? 'text-sky-600' : 'text-gray-500'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">Telegram Bot</p>
                      <p className="text-[11px] text-gray-500 truncate">
                        {isTelegramVerified ? 'Verified ✓' : `@${telegramBotUsername}`}
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              {verificationMethodTab === 'phone_email' ? (
                isPhoneVerified ? (
                  <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-lg text-left space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                          <Check className="w-4 h-4" />
                        </div>
                        <div>
                          <h4 className="font-semibold text-indigo-950 text-sm">
                            Mobile Number Verified via SMS OTP
                          </h4>
                          <p className="text-xs text-indigo-800 tabular-nums font-medium">
                            {phone}
                            {(phoneEmailFirstName || phoneEmailLastName) && (
                              <span className="ml-2 text-indigo-700">
                                ({[phoneEmailFirstName, phoneEmailLastName].filter(Boolean).join(' ')})
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] uppercase font-semibold bg-white text-indigo-700 px-2.5 py-0.5 rounded-lg border border-indigo-200 shrink-0">
                        Phone.Email OTP
                      </span>
                    </div>

                    <p className="text-xs text-indigo-900 leading-relaxed">
                      Your mobile number passed SMS OTP verification. Click below to proceed to Step 2 and upload your PAN Card or National ID.
                    </p>
                    {successMsg && (
                      <div className="p-2.5 bg-white border border-indigo-200 rounded-lg text-xs text-indigo-800 font-medium flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                        <span>{successMsg}</span>
                      </div>
                    )}
                    <div className="flex flex-col sm:flex-row items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStep(2);
                          setErrorMsg('');
                        }}
                        className="w-full sm:flex-1 py-2.5 px-4 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <span>Proceed to Step 2: Upload Documents</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsPhoneVerified(false);
                          setPhoneVerificationMethod(undefined);
                          setPhoneEmailFirstName('');
                          setPhoneEmailLastName('');
                          setErrorMsg('');
                          setSuccessMsg('');
                          setPhoneEmailWidgetKey((k) => k + 1);
                        }}
                        className="text-xs text-gray-600 hover:text-gray-900 underline px-2 py-1 font-medium cursor-pointer"
                      >
                        Re-verify Number
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 bg-indigo-50/50 border border-indigo-200 rounded-lg text-left space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                          <MessageSquare className="w-4 h-4" />
                        </div>
                        <div>
                          <h4 className="font-bold text-gray-900 text-sm">
                            SMS OTP Verification (Phone.Email)
                          </h4>
                          <p className="text-[11px] text-gray-600">
                            Click the button below to receive a one-time SMS code and verify your mobile number
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setErrorMsg('');
                          setPhoneEmailWidgetKey((k) => k + 1);
                        }}
                        className="text-[11px] font-semibold bg-white hover:bg-indigo-100 text-indigo-700 px-2.5 py-1 rounded-lg border border-indigo-200 shrink-0 inline-flex items-center gap-1 cursor-pointer"
                        title="Reload Phone.Email OTP button"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Reload</span>
                      </button>
                    </div>

                    {isPhoneEmailVerifying ? (
                      <div className="p-4 bg-white border border-indigo-200 rounded-lg flex items-center justify-center gap-2.5 text-xs font-semibold text-indigo-900">
                        <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                        <span>Confirming your SMS OTP verification with backend...</span>
                      </div>
                    ) : (
                      <div className="p-4 bg-white border border-indigo-100 rounded-lg flex flex-col items-center justify-center gap-2.5 text-center">
                        <div
                          className="pe_signin_button flex items-center justify-center"
                          data-client-id={phoneEmailClientId}
                        >
                          <a
                            href={`https://auth.phone.email/log-in?client_id=${encodeURIComponent(phoneEmailClientId)}&auth_type=8&origin=${encodeURIComponent(typeof window !== 'undefined' ? window.location.href : '')}`}
                            target="_blank"
                            rel="opener"
                            onClick={() => {
                              setErrorMsg('');
                              lastHandledPhoneEmailUrlRef.current = '';
                              setPhoneEmailAwaitingCallback(true);
                            }}
                            style={{
                              backgroundColor: phoneEmailButtonConfig.buttonColor,
                              color: phoneEmailButtonConfig.buttonTextColor,
                              borderRadius: `${phoneEmailButtonConfig.borderRadius}px`,
                            }}
                            className="inline-flex items-center justify-center gap-2.5 px-5 py-3 font-bold text-sm shadow-xs hover:opacity-95 transition-opacity cursor-pointer no-underline"
                          >
                            <MessageSquare className="w-4 h-4 shrink-0" />
                            <span>{phoneEmailButtonConfig.buttonText}</span>
                          </a>
                        </div>
                        {phoneEmailAwaitingCallback ? (
                          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-200">
                            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span>Waiting for SMS OTP completion in the Phone.Email window...</span>
                          </div>
                        ) : (
                          <p className="text-[11px] text-gray-500">
                            Opens the secure Phone.Email SMS OTP window and automatically links your verified number.
                          </p>
                        )}
                      </div>
                    )}

                    {successMsg && (
                      <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg text-xs text-green-700 font-medium flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>{successMsg}</span>
                      </div>
                    )}

                    {errorMsg && (
                      <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{errorMsg}</span>
                      </div>
                    )}
                  </div>
                )
              ) : isTelegramVerified ? (
                <div className="p-4 bg-sky-50 border border-sky-200 rounded-lg text-left space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center shrink-0">
                        <Check className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-semibold text-sky-950 text-sm">
                          Telegram Account Verified
                        </h4>
                        <p className="text-xs text-sky-800 font-medium truncate">
                          @{telegramUsername} &bull; via @{telegramBotUsername}
                          {telegramUserId ? ` • TG ID ${telegramUserId}` : ''}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] uppercase font-semibold bg-white text-sky-700 px-2.5 py-0.5 rounded-lg border border-sky-200 shrink-0">
                      Bot Verified
                    </span>
                  </div>
                  <p className="text-xs text-sky-900 leading-relaxed">
                    Your Telegram account is confirmed via @{telegramBotUsername}. Proceed to Step 2 to upload your PAN Card or National ID.
                  </p>
                  {telegramSharedCount > 1 && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        This Telegram account is verified across <strong>{telegramSharedCount}</strong> AutoBid profiles and is visible to Verification Staff during KYC review.
                      </span>
                    </div>
                  )}
                  {successMsg && (
                    <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg text-xs text-green-700 font-medium flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{successMsg}</span>
                    </div>
                  )}
                  <div className="flex flex-col sm:flex-row items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveStep(2);
                        setErrorMsg('');
                      }}
                      className="w-full sm:flex-1 py-2.5 px-4 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>Proceed to Step 2: Upload Documents</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsTelegramVerified(false);
                        setTelegramChallenge(null);
                        setErrorMsg('');
                        setSuccessMsg('');
                        setTelegramPendingNotice('');
                      }}
                      className="text-xs text-gray-600 hover:text-gray-900 underline px-2 py-1 font-medium cursor-pointer"
                    >
                      Re-verify Telegram
                    </button>
                  </div>
                </div>
              ) : telegramBotConfigured === false ? (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-left space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                      <AlertTriangle className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-amber-950">
                        Telegram Bot Setup Required
                      </h4>
                      <p className="text-xs text-amber-900 leading-relaxed">
                        The server has not been configured with <code className="font-mono bg-white/80 px-1 py-0.5 rounded border border-amber-200">TELEGRAM_BOT_TOKEN</code> for <strong>@{telegramBotUsername}</strong> yet. Add <code className="font-mono bg-white/80 px-1 py-0.5 rounded border border-amber-200">TELEGRAM_BOT_TOKEN</code> in server environment Secrets, then click retry.
                      </p>
                    </div>
                  </div>
                  {errorMsg && (
                    <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleStartTelegramVerification(false)}
                    disabled={isStartingTelegram}
                    className="w-full py-2.5 px-4 bg-sky-600 hover:bg-sky-700 disabled:bg-gray-300 text-white font-semibold rounded-lg text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${isStartingTelegram ? 'animate-spin' : ''}`} />
                    <span>{isStartingTelegram ? 'Checking Bot Connection...' : `Retry @${telegramBotUsername}`}</span>
                  </button>
                </div>
              ) : (
                <div className="p-4 bg-sky-50/70 border border-sky-200 rounded-lg text-left space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center shrink-0">
                        <Send className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-bold text-sky-950 text-sm">
                          Verify via @{telegramBotUsername}
                        </h4>
                        <p className="text-[11px] text-sky-800 truncate">
                          One Telegram account can verify one or multiple AutoBid profiles
                        </p>
                      </div>
                    </div>
                    {telegramChallenge && (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold bg-white text-sky-700 px-2.5 py-1 rounded-lg border border-sky-200 shrink-0">
                        <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse" />
                        <span>Listening</span>
                      </span>
                    )}
                  </div>

                  {/* Optional Telegram @username lock/hint */}
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-sky-950">
                      Expected Telegram Username (Optional)
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500">
                          @
                        </span>
                        <input
                          type="text"
                          value={telegramInputHandle}
                          onChange={(e) => setTelegramInputHandle(e.target.value.replace(/^@/, ''))}
                          placeholder="Leave blank to auto-detect from Telegram"
                          className="w-full pl-7 pr-3 py-2 bg-white border border-sky-200 rounded-lg text-xs text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleStartTelegramVerification(false, telegramInputHandle)}
                        disabled={isStartingTelegram}
                        className="px-3 py-2 bg-white hover:bg-sky-100 text-sky-900 border border-sky-200 rounded-lg text-xs font-semibold transition-colors shrink-0 cursor-pointer"
                      >
                        {isStartingTelegram ? 'Updating...' : 'Apply'}
                      </button>
                    </div>
                  </div>

                  {isStartingTelegram && !telegramChallenge ? (
                    <div className="p-4 bg-white rounded-lg border border-sky-200 flex items-center justify-center gap-2 text-xs text-sky-900 font-medium">
                      <RefreshCw className="w-4 h-4 animate-spin text-sky-600" />
                      <span>Generating your unique Telegram verification link...</span>
                    </div>
                  ) : telegramChallenge ? (
                    <div className="p-3.5 bg-white rounded-lg border border-sky-200 space-y-3">
                      <ol className="text-xs text-gray-700 space-y-1.5 list-decimal list-inside">
                        <li>
                          Tap <strong>Open @{telegramChallenge.botUsername}</strong> below to launch Telegram.
                        </li>
                        <li>
                          Press <strong>Start</strong> inside the bot chat (or send the{' '}
                          <code className="font-mono text-sky-800 bg-sky-50 px-1 rounded">/start</code> command below).
                        </li>
                        <li>
                          Return here &mdash; verification completes automatically once received.
                        </li>
                      </ol>

                      <a
                        href={telegramChallenge.deepLinkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-2.5 px-4 bg-sky-600 hover:bg-sky-700 text-white font-semibold rounded-lg text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        <span>Open @{telegramChallenge.botUsername} in Telegram</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-gray-600">
                          <span>Manual fallback command in @{telegramChallenge.botUsername}:</span>
                          {telegramCopied && (
                            <span className="text-green-700 font-semibold">Copied ✓</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded-lg font-mono text-[11px] text-gray-800 truncate select-all">
                            {telegramChallenge.startCommand}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopyTelegramCommand()}
                            className="px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0"
                            title="Copy /start command"
                          >
                            {telegramCopied ? (
                              <Check className="w-3.5 h-3.5 text-green-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{telegramCopied ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-gray-100">
                        <button
                          type="button"
                          onClick={() => void handleCheckTelegramVerification(true)}
                          disabled={isCheckingTelegram}
                          className="flex-1 py-2 px-3 bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${isCheckingTelegram ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {isCheckingTelegram ? 'Checking Telegram...' : 'Check Verification Now'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleStartTelegramVerification(false)}
                          disabled={isStartingTelegram}
                          className="py-2 px-3 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                        >
                          New Link
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartTelegramVerification(false)}
                      disabled={isStartingTelegram}
                      className="w-full py-2.5 px-4 bg-sky-600 hover:bg-sky-700 text-white font-semibold rounded-lg text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Generate Telegram Verification Link</span>
                    </button>
                  )}

                  {telegramPendingNotice && !errorMsg && (
                    <div className="p-2.5 bg-white border border-sky-200 rounded-lg text-xs text-sky-900 font-medium flex items-start gap-2">
                      <Clock className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
                      <span>{telegramPendingNotice}</span>
                    </div>
                  )}

                  {errorMsg && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* STEP 2: ID DOCUMENT UPLOAD */}
          {activeStep === 2 && (
            <div className="space-y-4">
              <div className="p-3 bg-green-50 border border-green-200 rounded-lg flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0" />
                  {isPhoneVerified && (
                    <span className="text-green-900 font-medium">
                      Verified Mobile: <strong className="tabular-nums">{phone}</strong>
                    </span>
                  )}
                  {isPhoneVerified && isTelegramVerified && (
                    <span className="text-green-700">&bull;</span>
                  )}
                  {isTelegramVerified && (
                    <span className="text-green-900 font-medium">
                      Verified Telegram: <strong>@{telegramUsername}</strong>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveStep(1)}
                  className="text-xs text-green-800 hover:text-green-950 font-semibold underline cursor-pointer shrink-0"
                >
                  Change
                </button>
              </div>

              {docScanPhase === 'upload' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1.5">
                      Choose Document to Authenticate
                    </label>
                    <div className="grid grid-cols-2 gap-1.5 p-1 bg-gray-100 rounded-lg border border-gray-200">
                      <button
                        type="button"
                        disabled={aiScanning}
                        onClick={() => {
                          setDocType('pan_card');
                          setErrorMsg('');
                        }}
                        className={`py-2 px-2 rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                          docType === 'pan_card'
                            ? 'bg-white text-red-600 shadow-xs border border-gray-200'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>PAN Card</span>
                      </button>
                      <button
                        type="button"
                        disabled={aiScanning}
                        onClick={() => {
                          setDocType('national_id');
                          setErrorMsg('');
                        }}
                        className={`py-2 px-2 rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                          docType === 'national_id'
                            ? 'bg-white text-red-600 shadow-xs border border-gray-200'
                            : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        <IdCard className="w-3.5 h-3.5" />
                        <span>National ID</span>
                      </button>
                    </div>
                  </div>

                  {docType === 'pan_card' ? (
                    <div className="p-4 bg-gray-50 rounded-lg border border-gray-200 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-gray-900 flex items-center gap-1.5">
                          <CreditCard className="w-4 h-4 text-gray-700" />
                          <span>PAN Card Scan</span>
                        </span>
                        <span className="text-[11px] font-medium bg-white text-gray-700 border border-gray-200 px-2 py-0.5 rounded-lg flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-red-600" />
                          <span>Groq AI Auto-Fill</span>
                        </span>
                      </div>

                      <p className="text-xs text-gray-600 leading-relaxed">
                        Upload your PAN Card photo. Groq AI will automatically scan and extract your Name, PAN Number, and Date of Birth for confirmation.
                      </p>

                      {panImage ? (
                        <div className="relative rounded-lg overflow-hidden border border-gray-200 bg-white p-2">
                          <img
                            src={panImage}
                            alt="PAN preview"
                            className="w-full h-36 object-contain rounded-lg bg-gray-50"
                          />
                          {!aiScanning && (
                            <button
                              type="button"
                              onClick={() => {
                                setPanImage(null);
                                setScanResult(null);
                              }}
                              className="absolute top-2 right-2 bg-red-600 hover:bg-red-700 text-white rounded-lg p-1 transition-colors cursor-pointer"
                              title="Remove photo"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ) : (
                        <label className="border border-dashed border-gray-300 hover:border-red-500 bg-white rounded-lg p-5 flex flex-col items-center justify-center cursor-pointer transition-colors">
                          <Camera className="w-6 h-6 text-gray-500 mb-1.5" />
                          <span className="text-xs font-semibold text-gray-800">
                            Click to Upload PAN Card Photo
                          </span>
                          <span className="text-xs text-gray-400 mt-0.5">
                            JPG, PNG, WebP &bull; Groq AI scans automatically
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) =>
                              handleFileChange(e, setPanImage, (compressed) => {
                                void runGroqDocumentScan({
                                  targetDocType: 'pan_card',
                                  frontImg: compressed,
                                });
                              })
                            }
                          />
                        </label>
                      )}
                    </div>
                  ) : (
                    <div className="p-4 bg-gray-50 rounded-lg border border-gray-200 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-gray-900 flex items-center gap-1.5">
                          <IdCard className="w-4 h-4 text-gray-700" />
                          <span>National ID Scan</span>
                        </span>
                        <span className="text-[11px] font-medium bg-white text-gray-700 border border-gray-200 px-2 py-0.5 rounded-lg flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-red-600" />
                          <span>Groq AI Auto-Fill</span>
                        </span>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          Select ID Document Type *
                        </label>
                        <select
                          value={nationalIdType}
                          disabled={aiScanning}
                          onChange={(e: any) => setNationalIdType(e.target.value)}
                          className="w-full px-3 py-2.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-xs font-medium text-gray-900"
                        >
                          <option value="Aadhaar Card">Aadhaar Card (UIDAI)</option>
                          <option value="Voter ID">Voter ID / EPIC</option>
                          <option value="Passport">Passport</option>
                          <option value="Driving License">Driving License</option>
                        </select>
                      </div>

                      <p className="text-xs text-gray-600 leading-relaxed">
                        Upload your {nationalIdType} photo(s). Groq AI will automatically read and fill your Name, ID Number, and Date of Birth.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Front Photo *
                          </label>
                          {nationalIdFront ? (
                            <div className="relative rounded-lg overflow-hidden border border-gray-200 bg-white p-1.5">
                              <img
                                src={nationalIdFront}
                                alt="ID Front"
                                className="w-full h-24 object-contain rounded-lg bg-gray-50"
                              />
                              {!aiScanning && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNationalIdFront(null);
                                    setScanResult(null);
                                  }}
                                  className="absolute top-1.5 right-1.5 bg-red-600 text-white rounded-lg p-1 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          ) : (
                            <label className="border border-dashed border-gray-300 hover:border-red-500 bg-white rounded-lg p-4 flex flex-col items-center justify-center cursor-pointer transition-colors text-center">
                              <FileText className="w-5 h-5 text-gray-500 mb-1" />
                              <span className="text-xs font-semibold text-gray-700">Upload Front</span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) =>
                                  handleFileChange(e, setNationalIdFront, (compressed) => {
                                    void runGroqDocumentScan({
                                      targetDocType: 'national_id',
                                      idSubType: nationalIdType,
                                      frontImg: compressed,
                                      backImg: nationalIdBack,
                                    });
                                  })
                                }
                              />
                            </label>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Back Photo (Optional)
                          </label>
                          {nationalIdBack ? (
                            <div className="relative rounded-lg overflow-hidden border border-gray-200 bg-white p-1.5">
                              <img
                                src={nationalIdBack}
                                alt="ID Back"
                                className="w-full h-24 object-contain rounded-lg bg-gray-50"
                              />
                              {!aiScanning && (
                                <button
                                  type="button"
                                  onClick={() => setNationalIdBack(null)}
                                  className="absolute top-1.5 right-1.5 bg-red-600 text-white rounded-lg p-1 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          ) : (
                            <label className="border border-dashed border-gray-300 hover:border-red-500 bg-white rounded-lg p-4 flex flex-col items-center justify-center cursor-pointer transition-colors text-center">
                              <FileText className="w-5 h-5 text-gray-500 mb-1" />
                              <span className="text-xs font-semibold text-gray-700">Upload Back</span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) =>
                                  handleFileChange(e, setNationalIdBack, (compressed) => {
                                    if (nationalIdFront) {
                                      void runGroqDocumentScan({
                                        targetDocType: 'national_id',
                                        idSubType: nationalIdType,
                                        frontImg: nationalIdFront,
                                        backImg: compressed,
                                      });
                                    }
                                  })
                                }
                              />
                            </label>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {aiScanning && (
                    <div className="p-3.5 bg-gray-900 text-white rounded-lg flex items-center gap-3 text-xs">
                      <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-red-400" />
                      <div>
                        <p className="font-semibold">
                          Groq AI is analyzing your {docType === 'pan_card' ? 'PAN Card' : nationalIdType}...
                        </p>
                        <p className="text-gray-300 text-[11px] mt-0.5">
                          Extracting Name, Document Number, and Date of Birth automatically.
                        </p>
                      </div>
                    </div>
                  )}

                  {errorMsg && (
                    <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <div className="p-3 bg-gray-50 rounded-lg text-xs text-gray-500 leading-normal border border-gray-200 flex items-start gap-2">
                    <Lock className="w-4 h-4 text-gray-500 shrink-0 mt-0.5" />
                    <span>
                      Encrypted identity verification. Reviewed securely by AutoBid Compliance. Never shared with third parties.
                    </span>
                  </div>
                </>
              ) : (
                <form id="identity-verification-form" onSubmit={handleSubmit} className="space-y-4">
                  <div className="p-4 bg-gray-50 rounded-lg border border-gray-200 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <Sparkles className="w-4 h-4 text-red-600 shrink-0" />
                          <h4 className="text-sm font-semibold text-gray-900">
                            {docType === 'pan_card' ? 'PAN Card' : nationalIdType} Details &mdash; Are these correct?
                          </h4>
                        </div>
                        <p className="text-xs text-gray-600 mt-0.5 leading-relaxed">
                          Groq AI detected this upload as{' '}
                          <strong>{docType === 'pan_card' ? 'PAN Card' : nationalIdType}</strong> and extracted the details below. Confirm and submit, or edit if anything needs changing.
                        </p>
                      </div>
                      {scanResult && scanResult.confidenceScore > 0 && (
                        <span className="text-[11px] font-semibold bg-green-50 text-green-700 border border-green-200 px-2 py-0.5 rounded-lg shrink-0">
                          {scanResult.confidenceScore}% AI Match
                        </span>
                      )}
                    </div>

                    {scanResult?.wasAutoSwitchedFrom && (
                      <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          Uploaded document was identified as{' '}
                          <strong>{docType === 'pan_card' ? 'PAN Card' : nationalIdType}</strong>{' '}
                          (instead of {scanResult.wasAutoSwitchedFrom}), so your{' '}
                          <strong>{docType === 'pan_card' ? 'PAN Card' : nationalIdType}</strong>{' '}
                          details were extracted automatically.
                        </span>
                      </div>
                    )}

                    {/* Uploaded Document Strip */}
                    <div className="flex items-center gap-2.5 bg-white border border-gray-200 rounded-lg p-2.5">
                      {docType === 'pan_card' && panImage && (
                        <img
                          src={panImage}
                          alt="PAN Card"
                          className="w-16 h-11 object-cover rounded border border-gray-200 shrink-0"
                        />
                      )}
                      {docType === 'national_id' && nationalIdFront && (
                        <img
                          src={nationalIdFront}
                          alt="ID Front"
                          className="w-16 h-11 object-cover rounded border border-gray-200 shrink-0"
                        />
                      )}
                      {docType === 'national_id' && nationalIdBack && (
                        <img
                          src={nationalIdBack}
                          alt="ID Back"
                          className="w-16 h-11 object-cover rounded border border-gray-200 shrink-0"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-gray-900 truncate">
                          {docType === 'pan_card' ? 'PAN Card Photo' : `${nationalIdType} Uploaded`}
                        </p>
                        <p className="text-[11px] text-gray-500 truncate">
                          {scanResult?.notes || 'Scanned by Groq AI'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {docType === 'national_id' && !nationalIdBack && !aiScanning && (
                          <label className="text-[11px] font-semibold text-gray-700 hover:text-gray-900 bg-gray-50 hover:bg-gray-100 border border-gray-200 px-2.5 py-1.5 rounded-lg cursor-pointer">
                            + Back Photo
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) =>
                                handleFileChange(e, setNationalIdBack, (compressed) => {
                                  if (nationalIdFront) {
                                    void runGroqDocumentScan({
                                      targetDocType: 'national_id',
                                      idSubType: nationalIdType,
                                      frontImg: nationalIdFront,
                                      backImg: compressed,
                                    });
                                  }
                                })
                              }
                            />
                          </label>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setDocScanPhase('upload');
                            setErrorMsg('');
                          }}
                          className="text-[11px] font-semibold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 px-2.5 py-1.5 rounded-lg cursor-pointer"
                        >
                          Re-upload
                        </button>
                      </div>
                    </div>

                    {aiScanning && (
                      <div className="p-3 bg-gray-900 text-white rounded-lg flex items-center gap-2.5 text-xs">
                        <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-red-400" />
                        <span>Re-scanning updated document with Groq AI...</span>
                      </div>
                    )}

                    {/* Extracted Summary or Editable Fields */}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-semibold text-gray-800">
                        Extracted Details
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsEditingExtracted((prev) => !prev)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:text-red-700 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{isEditingExtracted ? 'Done Editing' : 'Edit Details'}</span>
                      </button>
                    </div>

                    {!isEditingExtracted ? (
                      <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100 text-xs">
                        <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                          <span className="text-gray-500">Detected Document</span>
                          <span className="font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded">
                            {docType === 'pan_card' ? 'PAN Card' : nationalIdType}
                          </span>
                        </div>
                        <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                          <span className="text-gray-500">Full Legal Name</span>
                          <span className="font-semibold text-gray-900 text-right">
                            {fullName || 'Not detected'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                          <span className="text-gray-500">
                            {docType === 'pan_card' ? 'PAN Number' : `${nationalIdType} Number`}
                          </span>
                          <span className="font-semibold text-gray-900 tabular-nums tracking-wide text-right">
                            {(docType === 'pan_card' ? panNumber : nationalIdNumber) || 'Not detected'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                          <span className="text-gray-500">Date of Birth</span>
                          <span className="font-semibold text-gray-900 tabular-nums text-right">
                            {dob || 'Not printed / Optional'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 bg-white border border-gray-200 rounded-lg p-3.5">
                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Document Type *
                          </label>
                          <select
                            value={docType === 'pan_card' ? 'PAN Card' : nationalIdType}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === 'PAN Card') {
                                const imgToKeep = panImage || nationalIdFront;
                                if (imgToKeep) setPanImage(imgToKeep);
                                setNationalIdFront(null);
                                if (!panNumber && nationalIdNumber) setPanNumber(nationalIdNumber);
                                setDocType('pan_card');
                              } else {
                                const imgToKeep = nationalIdFront || panImage;
                                if (imgToKeep) setNationalIdFront(imgToKeep);
                                setPanImage(null);
                                if (!nationalIdNumber && panNumber) setNationalIdNumber(panNumber);
                                setNationalIdType(
                                  val as 'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License'
                                );
                                setDocType('national_id');
                              }
                            }}
                            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white text-sm text-gray-900"
                          >
                            <option value="PAN Card">PAN Card</option>
                            <option value="Aadhaar Card">Aadhaar Card (UIDAI)</option>
                            <option value="Voter ID">Voter ID / EPIC</option>
                            <option value="Passport">Passport</option>
                            <option value="Driving License">Driving License</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Full Legal Name (as on ID) *
                          </label>
                          <input
                            type="text"
                            required
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            placeholder="Full name as printed on ID"
                            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white text-sm text-gray-900"
                          />
                        </div>

                        {docType === 'pan_card' ? (
                          <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">
                              PAN Number *
                            </label>
                            <input
                              type="text"
                              maxLength={10}
                              required
                              value={panNumber}
                              onChange={(e) => setPanNumber(e.target.value.toUpperCase())}
                              placeholder="ABCDE1234F"
                              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white tabular-nums font-semibold tracking-wider text-sm text-gray-900"
                            />
                          </div>
                        ) : (
                          <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">
                              {nationalIdType} Number *
                            </label>
                            <input
                              type="text"
                              required
                              value={nationalIdNumber}
                              onChange={(e) => setNationalIdNumber(e.target.value.toUpperCase())}
                              placeholder={`Enter ${nationalIdType} number`}
                              className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white tabular-nums font-semibold text-sm text-gray-900"
                            />
                          </div>
                        )}

                        <div>
                          <label className="block text-xs font-medium text-gray-700 mb-1">
                            Date of Birth
                          </label>
                          <input
                            type="date"
                            value={dob}
                            onChange={(e) => setDob(e.target.value)}
                            className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white text-sm text-gray-900"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {errorMsg && (
                    <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  {successMsg && (
                    <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg text-xs text-green-700 font-medium flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{successMsg}</span>
                    </div>
                  )}

                  <div className="p-3 bg-gray-50 rounded-lg text-xs text-gray-500 leading-normal border border-gray-200 flex items-start gap-2">
                    <Lock className="w-4 h-4 text-gray-500 shrink-0 mt-0.5" />
                    <span>
                      By submitting, you confirm that the scanned details match your official document for Admin verification.
                    </span>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="sticky bottom-0 shrink-0 flex items-center gap-3 px-4 py-3 border-t border-gray-200 bg-white z-30 mt-auto">
          {activeStep === 1 ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 py-2.5 bg-gray-50 hover:bg-gray-100 text-gray-800 border border-gray-200 font-medium rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <X className="w-4 h-4" />
                <span>Cancel</span>
              </button>
              {isStep1Verified ? (
                <button
                  type="button"
                  onClick={() => {
                    setActiveStep(2);
                    setErrorMsg('');
                  }}
                  className="flex-[1.6] py-2.5 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Proceed to Step 2</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : verificationMethodTab === 'telegram' ? (
                telegramChallenge?.deepLinkUrl ? (
                  <a
                    href={telegramChallenge.deepLinkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-[1.6] py-2.5 bg-sky-600 hover:bg-sky-700 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>Verify via Telegram</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleStartTelegramVerification(false)}
                    disabled={isStartingTelegram}
                    className="flex-[1.6] py-2.5 bg-sky-600 hover:bg-sky-700 disabled:bg-gray-300 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>{isStartingTelegram ? 'Preparing Telegram...' : 'Verify via Telegram'}</span>
                  </button>
                )
              ) : (
                <a
                  href={`https://auth.phone.email/log-in?client_id=${encodeURIComponent(phoneEmailClientId)}&auth_type=8&origin=${encodeURIComponent(typeof window !== 'undefined' ? window.location.href : '')}`}
                  target="_blank"
                  rel="opener"
                  onClick={() => {
                    setErrorMsg('');
                    lastHandledPhoneEmailUrlRef.current = '';
                    setPhoneEmailAwaitingCallback(true);
                  }}
                  className="flex-[1.6] py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>{isPhoneEmailVerifying ? 'Confirming OTP...' : 'Verify with SMS OTP'}</span>
                </a>
              )}
            </>
          ) : docScanPhase === 'upload' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveStep(1);
                  setErrorMsg('');
                }}
                className="flex-1 py-2.5 bg-gray-50 hover:bg-gray-100 text-gray-800 border border-gray-200 font-medium rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back to Step 1</span>
              </button>
              <button
                type="button"
                disabled={
                  aiScanning ||
                  (docType === 'pan_card' ? !panImage : !nationalIdFront)
                }
                onClick={() => {
                  if (docType === 'pan_card' && panImage) {
                    void runGroqDocumentScan({
                      targetDocType: 'pan_card',
                      frontImg: panImage,
                    });
                  } else if (docType === 'national_id' && nationalIdFront) {
                    void runGroqDocumentScan({
                      targetDocType: 'national_id',
                      idSubType: nationalIdType,
                      frontImg: nationalIdFront,
                      backImg: nationalIdBack,
                    });
                  }
                }}
                className="flex-[1.6] py-2.5 bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {aiScanning ? (
                  <span>Groq AI Scanning...</span>
                ) : (docType === 'pan_card' ? panImage : nationalIdFront) ? (
                  <>
                    <span>Scan &amp; Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                ) : (
                  <span>Upload Document to Scan</span>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setDocScanPhase('upload');
                  setErrorMsg('');
                }}
                className="flex-1 py-2.5 bg-gray-50 hover:bg-gray-100 text-gray-800 border border-gray-200 font-medium rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Re-upload</span>
              </button>
              <button
                type="submit"
                form="identity-verification-form"
                disabled={isSubmitting || aiScanning}
                className="flex-[1.6] py-2.5 bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-semibold rounded-lg transition-colors text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {aiScanning ? (
                  <span>Groq AI Scanning...</span>
                ) : isSubmitting ? (
                  <span>Submitting...</span>
                ) : (
                  <>
                    <span>Submit Verification</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
