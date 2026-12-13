import React, { useState, useEffect, useRef } from 'react';
import {
  MessageCircle,
  Plus,
  Search,
  Mail,
  ChevronLeft,
  Send,
  Mic,
  Play,
  Pause,
  IndianRupee,
  X,
  AlertTriangle,
  Check,
  Loader2,
  ArrowRight,
  ShieldCheck,
  Car,
  Wallet
} from 'lucide-react';
import { User, DirectChat, DirectChatMessage, DirectChatSuggestedVehicle, Deal } from '../types';
import { db } from '../firebase';
import {
  collection,
  doc,
  query,
  where,
  orderBy,
  onSnapshot,
  setDoc,
  updateDoc
} from 'firebase/firestore';

import { authFetch } from '../utils/apiClient';
import { fetchUserById, fetchUsersByIds, fetchUsersSamplePage, searchUsersByPrefix } from '../utils/userCache';
import {
  ContactCautionModal,
  UnprotectedRiskModal,
  PROTECTED_MODE_BADGE_TEXT,
  isDealProtected
} from './DealAssuranceModalBanner';

interface DirectChatViewProps {
  currentUser: User;
  onNavigate: (view: string) => void;
  targetUser?: User | null;
  onViewProfile?: (user: User) => void;
  allUsers?: User[];
  onUpdateCurrentUser?: (updated: Partial<User>) => void;
  onOpenDealById?: (dealId: string) => void;
  onDealUpdated?: (deal: Deal) => void;
}

export const DirectChatView: React.FC<DirectChatViewProps> = ({
  currentUser,
  onNavigate,
  onViewProfile,
  allUsers = [],
  targetUser,
  onUpdateCurrentUser,
  onOpenDealById,
  onDealUpdated
}) => {
  const [chats, setChats] = useState<DirectChat[]>([]);
  const [activeChat, setActiveChat] = useState<DirectChat | null>(null);
  const [messages, setMessages] = useState<DirectChatMessage[]>([]);
  const [messageText, setMessageText] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [isLoadingChats, setIsLoadingChats] = useState(true);
  const [isSending, setIsSending] = useState(false);

  // Per-linked-vehicle Deal Assurance & Protection Context
  const [linkedDeal, setLinkedDeal] = useState<Deal | null>(null);
  const [linkedIsProtected, setLinkedIsProtected] = useState(false);
  const [linkedFee, setLinkedFee] = useState(0);
  const [linkingVehicleId, setLinkingVehicleId] = useState<string | null>(null);
  const [payingProtection, setPayingProtection] = useState(false);

  // One-time risk notice & phone caution modals
  const [pendingResendText, setPendingResendText] = useState<string>('');
  const [showRiskModal, setShowRiskModal] = useState(false);
  const [cautionModal, setCautionModal] = useState<{
    open: boolean;
    protectedMode: boolean;
    message?: string;
  }>({ open: false, protectedMode: false });

  // New Chat Modal
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [userSearchQuery, setUserSearchQuery] = useState('');

  // Voice Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingError, setRecordingError] = useState('');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<any>(null);

  // Audio Playback State
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  // In-Chat Fund Transfer State
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferAmountInput, setTransferAmountInput] = useState('');
  const [transferNoteInput, setTransferNoteInput] = useState('');
  const [isTransferringFunds, setIsTransferringFunds] = useState(false);
  const [transferFeedback, setTransferFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Feedback / Gate Errors
  const [chatGateError, setChatGateError] = useState<{
    text: string;
    dealId?: string;
    isFeeGate?: boolean;
    isInsufficientFunds?: boolean;
  } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const loadChatContext = async (chatId: string) => {
    try {
      const res = await authFetch(`/api/direct-chats/${encodeURIComponent(chatId)}/context`);
      const data = await res.json();
      if (res.ok && data?.success) {
        if (data.chat) {
          setActiveChat((prev) => (prev && prev.id === chatId ? { ...prev, ...data.chat } : prev));
        }
        setLinkedDeal(data.linkedDeal || null);
        setLinkedIsProtected(Boolean(data.isProtected || isDealProtected(data.linkedDeal)));
        setLinkedFee(Number(data.fee || data.linkedDeal?.fee || 0));
      }
    } catch {
      // Non-blocking context sync
    }
  };

  useEffect(() => {
    if (!activeChat?.id) {
      setLinkedDeal(null);
      setLinkedIsProtected(false);
      setLinkedFee(0);
      return;
    }
    setChatGateError(null);
    void loadChatContext(activeChat.id);
  }, [activeChat?.id, activeChat?.linkedVehicleId]);

  const openTransferModal = () => {
    setTransferAmountInput('');
    setTransferNoteInput('');
    setTransferFeedback(null);
    setShowTransferModal(true);
  };

  const handleInChatTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !currentUser?.id) return;
    const other = getOtherParticipant(activeChat);
    if (!other?.id) return;

    const numericAmount = Number(transferAmountInput);
    if (!Number.isInteger(numericAmount) || numericAmount < 1 || numericAmount > 50000) {
      setTransferFeedback({ type: 'error', text: 'Enter a whole amount between ₹1 and ₹50,000.' });
      return;
    }

    const currentBalance = Number(currentUser.deposits) || 0;
    if (numericAmount > currentBalance) {
      setTransferFeedback({
        type: 'error',
        text: `Insufficient wallet balance (Available: ₹${currentBalance.toLocaleString()}).`,
      });
      return;
    }

    setIsTransferringFunds(true);
    setTransferFeedback(null);
    try {
      const res = await authFetch('/api/wallet/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientId: other.id,
          amount: numericAmount,
          note: transferNoteInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Transfer failed.');
      }

      if (typeof data.newBalance === 'number') {
        onUpdateCurrentUser?.({ deposits: data.newBalance });
      }
      setTransferAmountInput('');
      setTransferNoteInput('');
      setShowTransferModal(false);
    } catch (err: any) {
      setTransferFeedback({ type: 'error', text: err?.message || 'Failed to transfer funds.' });
    } finally {
      setIsTransferringFunds(false);
    }
  };

  // Subscribe to User's Direct Chats
  useEffect(() => {
    if (!currentUser?.id) return;
    setIsLoadingChats(true);
    const chatsRef = collection(db, 'direct_chats');
    const q = query(chatsRef, where('participantIds', 'array-contains', currentUser.id));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const chatList: DirectChat[] = [];
      snapshot.forEach((docSnap) => {
        chatList.push({ id: docSnap.id, ...docSnap.data() } as DirectChat);
      });
      chatList.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      setChats(chatList);
      setActiveChat((prev) => {
        if (!prev) return prev;
        const fresh = chatList.find((c) => c.id === prev.id);
        return fresh ? { ...prev, ...fresh } : prev;
      });
      setIsLoadingChats(false);

      const missingUids = chatList
        .map((c) => {
          const otherId = c.participantIds.find((id) => id !== currentUser.id);
          if (!otherId) return null;
          if (c.participants && c.participants[otherId]?.username) return null;
          return otherId;
        })
        .filter((uid): uid is string => Boolean(uid));
      if (missingUids.length > 0) {
        void fetchUsersByIds(missingUids);
      }
    }, (err) => {
      console.warn('Direct chats listener error:', err);
      setIsLoadingChats(false);
    });

    return () => unsubscribe();
  }, [currentUser?.id]);

  useEffect(() => {
    if (!showNewChatModal) return;
    const clean = userSearchQuery.trim().replace(/^@+/, '');
    const timer = setTimeout(() => {
      if (clean.length >= 1) {
        void searchUsersByPrefix(clean, 20);
      } else {
        void fetchUsersSamplePage(30);
      }
    }, clean.length >= 1 ? 260 : 0);
    return () => clearTimeout(timer);
  }, [showNewChatModal, userSearchQuery]);

  // Open or create chat if targetUser is provided
  useEffect(() => {
    if (!targetUser || !currentUser?.id || targetUser.id === currentUser.id) return;

    const chatId = [currentUser.id, targetUser.id].sort().join('_');
    const existing = chats.find(c => c.id === chatId);

    if (existing) {
      setActiveChat(existing);
    } else {
      const newChat: DirectChat = {
        id: chatId,
        participantIds: [currentUser.id, targetUser.id],
        participants: {
          [currentUser.id]: {
            username: currentUser.username,
            fullName: currentUser.fullName || currentUser.username,
            avatarUrl: currentUser.avatarUrl || ''
          },
          [targetUser.id]: {
            username: targetUser.username,
            fullName: targetUser.fullName || targetUser.username,
            avatarUrl: targetUser.avatarUrl || ''
          }
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        unreadCount: {
          [currentUser.id]: 0,
          [targetUser.id]: 0
        }
      };

      setDoc(doc(db, 'direct_chats', chatId), newChat, { merge: true })
        .then(() => setActiveChat(newChat))
        .catch((e) => {
          console.warn('Create chat error:', e);
          setActiveChat(newChat);
        });
    }
  }, [targetUser, currentUser?.id]);

  // Subscribe to active chat messages
  useEffect(() => {
    if (!activeChat?.id) {
      setMessages([]);
      return;
    }

    const messagesCol = collection(db, 'direct_chats', activeChat.id, 'messages');
    const q = query(messagesCol, orderBy('timestamp', 'asc'));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgList: DirectChatMessage[] = [];
      snapshot.forEach((docSnap) => {
        msgList.push({ id: docSnap.id, ...docSnap.data() } as DirectChatMessage);
      });
      setMessages(msgList);
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 80);

      if (activeChat.unreadCount && activeChat.unreadCount[currentUser.id] > 0) {
        updateDoc(doc(db, 'direct_chats', activeChat.id), {
          [`unreadCount.${currentUser.id}`]: 0
        }).catch(() => {});
      }
    }, (err) => {
      console.warn('Messages listener error:', err);
    });

    return () => unsubscribe();
  }, [activeChat?.id, currentUser?.id]);

  const getOtherParticipant = (chat: DirectChat) => {
    const otherId = chat.participantIds.find(id => id !== currentUser.id);
    if (!otherId) return { id: '', username: 'User', fullName: 'User', avatarUrl: '' };

    if (chat.participants && chat.participants[otherId]) {
      return { id: otherId, ...chat.participants[otherId] };
    }

    const userObj = allUsers.find(u => u.id === otherId);
    if (userObj) {
      return {
        id: otherId,
        username: userObj.username,
        fullName: userObj.fullName || userObj.username,
        avatarUrl: userObj.avatarUrl || ''
      };
    }

    return { id: otherId, username: 'AutoBid Member', fullName: 'AutoBid Member', avatarUrl: '' };
  };

  const handleLinkVehicle = async (vehicleId: string | null) => {
    if (!activeChat?.id || linkingVehicleId) return;
    setLinkingVehicleId(vehicleId || '__unlink__');
    setChatGateError(null);
    try {
      const res = await authFetch(`/api/direct-chats/${encodeURIComponent(activeChat.id)}/link-vehicle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleId }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Could not update selected vehicle.');
      }
      if (data.chat) {
        setActiveChat(data.chat);
        setChats((prev) => prev.map((c) => (c.id === data.chat.id ? data.chat : c)));
      }
      setLinkedDeal(data.linkedDeal || null);
      setLinkedIsProtected(Boolean(data.isProtected || isDealProtected(data.linkedDeal)));
      setLinkedFee(Number(data.fee || data.linkedDeal?.fee || 0));
    } catch (err: any) {
      setChatGateError({ text: err?.message || 'Failed to link vehicle to chat.' });
    } finally {
      setLinkingVehicleId(null);
    }
  };

  const handlePayLinkedVehicleFee = async () => {
    if (!activeChat?.linkedVehicleId || payingProtection) return;
    const other = getOtherParticipant(activeChat);
    setPayingProtection(true);
    setChatGateError(null);
    try {
      const res = await authFetch(`/api/deals/${encodeURIComponent(activeChat.linkedVehicleId)}/pay-fee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId: activeChat.id,
          counterpartyId: other.id,
        }),
      });
      const data = await res.json();
      if (res.status === 400 && data?.code === 'INSUFFICIENT_FUNDS') {
        setShowRiskModal(false);
        setChatGateError({
          text: data?.error || 'Insufficient wallet balance. Add money to your wallet to pay 0.047% protection.',
          isFeeGate: true,
          isInsufficientFunds: true,
          dealId: activeChat.linkedVehicleId,
        });
        return;
      }
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to pay deal protection fee.');
      }
      if (typeof data.newBalance === 'number') {
        onUpdateCurrentUser?.({ deposits: data.newBalance });
      }
      if (data.deal) {
        setLinkedDeal(data.deal);
        setLinkedIsProtected(true);
        setLinkedFee(Number(data.deal.fee || linkedFee));
        onDealUpdated?.(data.deal);
      } else {
        setLinkedIsProtected(true);
      }
      setShowRiskModal(false);
      // If user was trying to send a message when triggered from Risk Modal, send it now in Protected Mode
      if (pendingResendText.trim()) {
        const toSend = pendingResendText.trim();
        setPendingResendText('');
        await submitTextMessage(toSend, { riskAck: true, cautionAck: false });
      }
    } catch (err: any) {
      setChatGateError({ text: err?.message || 'Could not pay protection fee.' });
    } finally {
      setPayingProtection(false);
    }
  };

  const handleAcknowledgeUnprotectedRisk = async (alsoSendText?: string) => {
    if (!activeChat?.id) return;
    try {
      const res = await authFetch(`/api/direct-chats/${encodeURIComponent(activeChat.id)}/acknowledge-risk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (res.ok && data?.success && data.chat) {
        setActiveChat(data.chat);
        setChats((prev) => prev.map((c) => (c.id === data.chat.id ? data.chat : c)));
      } else {
        setActiveChat((prev) =>
          prev
            ? {
                ...prev,
                unprotectedRiskAckBy: {
                  ...(prev.unprotectedRiskAckBy || {}),
                  [currentUser.id]: Date.now(),
                },
              }
            : prev
        );
      }
      if (alsoSendText && alsoSendText.trim()) {
        const textVal = alsoSendText.trim();
        setPendingResendText('');
        await submitTextMessage(textVal, { riskAck: true, cautionAck: false });
      }
    } catch {
      if (alsoSendText && alsoSendText.trim()) {
        const textVal = alsoSendText.trim();
        setPendingResendText('');
        await submitTextMessage(textVal, { riskAck: true, cautionAck: false });
      }
    }
  };

  const submitTextMessage = async (
    textToSend: string,
    opts: { riskAck?: boolean; cautionAck?: boolean } = {}
  ) => {
    if (!textToSend.trim() || !activeChat || !currentUser?.id || isSending) return;

    const other = getOtherParticipant(activeChat);
    if ((currentUser.blockedUserIds || []).includes(other.id)) return;

    const hasAcked = Boolean(activeChat.unprotectedRiskAckBy?.[currentUser.id]);
    if (!linkedIsProtected && !hasAcked && !opts.riskAck) {
      setPendingResendText(textToSend);
      setShowRiskModal(true);
      return;
    }

    setMessageText('');
    setChatGateError(null);
    setIsSending(true);

    try {
      const res = await authFetch('/api/direct-chats/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId: activeChat.id,
          recipientId: other.id,
          vehicleId: activeChat.linkedVehicleId || undefined,
          type: 'text',
          text: textToSend,
          unprotectedRiskAcknowledged: Boolean(opts.riskAck || hasAcked),
          contactCautionAcknowledged: Boolean(opts.cautionAck),
        })
      });
      const data = await res.json();

      if (res.status === 422 && data?.code === 'UNPROTECTED_RISK_NOTICE_REQUIRED') {
        setMessageText(textToSend);
        setPendingResendText(textToSend);
        setShowRiskModal(true);
        return;
      }

      if (
        res.status === 422 &&
        (data?.code === 'CONTACT_CAUTION_UNPROTECTED' ||
          data?.code === 'CONTACT_CAUTION_PROTECTED' ||
          data?.code === 'CONTACT_SHARING_BLOCKED')
      ) {
        setMessageText(textToSend);
        setPendingResendText(textToSend);
        setCautionModal({
          open: true,
          protectedMode: Boolean(data?.protectedMode ?? linkedIsProtected),
          message: data?.error,
        });
        return;
      }

      if (!res.ok || !data?.success) {
        setMessageText(textToSend);
        setChatGateError({
          text: data?.error || 'Failed to send message.',
          dealId: data?.dealId,
          isFeeGate: data?.code === 'DEAL_FEE_REQUIRED'
        });
        return;
      }

      setPendingResendText('');
    } catch (err: any) {
      console.error('Error sending message:', err);
      setMessageText(textToSend);
      setChatGateError({ text: err?.message || 'Failed to send message.' });
    } finally {
      setIsSending(false);
    }
  };

  // Send Text Message (server-moderated via /api/direct-chats/send)
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = messageText.trim();
    if (!trimmed) return;
    await submitTextMessage(trimmed);
  };

  // VOICE RECORDING LOGIC
  const startRecording = async () => {
    setRecordingError('');
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setRecordingError('Voice recording is not supported in this browser.');
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];

      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/ogg')
        ? 'audio/ogg'
        : 'audio/mp4';

      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.start(200);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerIntervalRef.current = setInterval(() => {
        setRecordingSeconds(prev => prev + 1);
      }, 1000);
    } catch (err: any) {
      console.error('Microphone access error:', err);
      setRecordingError('Microphone access denied or unavailable. Please allow mic permission.');
      setIsRecording(false);
    }
  };

  const cancelRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
    }
    clearInterval(timerIntervalRef.current);
    setIsRecording(false);
    setRecordingSeconds(0);
    audioChunksRef.current = [];
  };

  const stopAndSendRecording = async () => {
    if (!mediaRecorderRef.current || !activeChat || !currentUser?.id) return;

    clearInterval(timerIntervalRef.current);
    const duration = recordingSeconds;
    setIsRecording(false);
    setIsSending(true);

    mediaRecorderRef.current.onstop = async () => {
      try {
        const audioBlob = new Blob(audioChunksRef.current, { type: mediaRecorderRef.current?.mimeType || 'audio/webm' });
        mediaRecorderRef.current?.stream.getTracks().forEach(track => track.stop());

        const reader = new FileReader();
        reader.readAsDataURL(audioBlob);
        reader.onloadend = async () => {
          try {
            const base64Audio = reader.result as string;
            const other = getOtherParticipant(activeChat);
            const hasAcked = Boolean(activeChat.unprotectedRiskAckBy?.[currentUser.id]);
            const res = await authFetch('/api/direct-chats/send', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chatId: activeChat.id,
                recipientId: other.id,
                vehicleId: activeChat.linkedVehicleId || undefined,
                type: 'voice',
                audioData: base64Audio,
                audioDuration: Math.max(1, duration),
                unprotectedRiskAcknowledged: hasAcked,
              })
            });
            const data = await res.json();
            if (res.status === 422 && data?.code === 'UNPROTECTED_RISK_NOTICE_REQUIRED') {
              setShowRiskModal(true);
              return;
            }
            if (!res.ok || !data?.success) {
              setChatGateError({
                text: data?.error || 'Failed to send voice message.',
                dealId: data?.dealId,
                isFeeGate: data?.code === 'DEAL_FEE_REQUIRED'
              });
            }
          } catch (sendErr: any) {
            setRecordingError(sendErr?.message || 'Failed to send voice note.');
          } finally {
            setIsSending(false);
            audioChunksRef.current = [];
          }
        };
      } catch (err: any) {
        console.error('Error saving voice message:', err);
        setRecordingError('Failed to encode or send voice note.');
        setIsSending(false);
      }
    };

    if (mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  // Play / Pause voice message
  const togglePlayAudio = (messageId: string, audioDataUrl?: string) => {
    if (!audioDataUrl) return;

    if (playingMessageId === messageId) {
      audioPlayerRef.current?.pause();
      setPlayingMessageId(null);
      return;
    }

    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
    }

    const audio = new Audio(audioDataUrl);
    audioPlayerRef.current = audio;
    setPlayingMessageId(messageId);

    audio.onended = () => {
      setPlayingMessageId(null);
    };

    audio.onerror = () => {
      console.warn('Audio playback error');
      setPlayingMessageId(null);
    };

    audio.play().catch(e => {
      console.warn('Play failed:', e);
      setPlayingMessageId(null);
    });
  };

  const startChatWithUser = (user: User) => {
    setShowNewChatModal(false);
    const chatId = [currentUser.id, user.id].sort().join('_');
    const existing = chats.find(c => c.id === chatId);

    if (existing) {
      setActiveChat(existing);
    } else {
      const newChat: DirectChat = {
        id: chatId,
        participantIds: [currentUser.id, user.id],
        participants: {
          [currentUser.id]: {
            username: currentUser.username,
            fullName: currentUser.fullName || currentUser.username,
            avatarUrl: currentUser.avatarUrl || ''
          },
          [user.id]: {
            username: user.username,
            fullName: user.fullName || user.username,
            avatarUrl: user.avatarUrl || ''
          }
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        unreadCount: {
          [currentUser.id]: 0,
          [user.id]: 0
        }
      };

      setDoc(doc(db, 'direct_chats', chatId), newChat, { merge: true })
        .then(() => setActiveChat(newChat))
        .catch(() => setActiveChat(newChat));
    }
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const formatTimestamp = (timestamp?: number) => {
    if (!timestamp) return '';
    const now = Date.now();
    const diff = now - timestamp;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return new Date(timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const filteredChats = chats.filter(c => {
    const other = getOtherParticipant(c);
    const q = searchFilter.toLowerCase();
    return (
      other.username.toLowerCase().includes(q) ||
      (other.fullName && other.fullName.toLowerCase().includes(q)) ||
      (c.lastMessage && c.lastMessage.toLowerCase().includes(q))
    );
  });

  const normalizedChatUserQuery = userSearchQuery.trim().toLowerCase().replace(/^@+/, '');
  const availableUsersToChat = allUsers.filter(
    u =>
      u.id !== currentUser.id &&
      (!normalizedChatUserQuery ||
        (u.username || '').toLowerCase().includes(normalizedChatUserQuery) ||
        (u.fullName && u.fullName.toLowerCase().includes(normalizedChatUserQuery)))
  );

  const availableBal = Math.max(0, Number(currentUser.deposits || 0) - Number(currentUser.heldDeposits || 0));
  const isProtectedChatView = Boolean(activeChat?.linkedVehicleId && linkedIsProtected);
  const effectiveLinkedFee = Number(linkedFee || linkedDeal?.fee || 0);
  const insufficientLinkedFee = effectiveLinkedFee > 0 && availableBal < effectiveLinkedFee;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 pb-24 md:pb-12">
      <div className="rounded-lg border border-gray-200 shadow-xs overflow-hidden bg-white flex flex-col md:flex-row h-[76vh] min-h-[540px]">
        {/* LEFT COLUMN: CONVERSATION LIST */}
        <div
          className={`w-full md:w-80 lg:w-96 border-r border-gray-200 flex flex-col bg-gray-50 ${
            activeChat ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* Header */}
          <div className="p-4 border-b border-gray-200 bg-white space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-gray-100 border border-gray-200 text-gray-700 flex items-center justify-center">
                  <MessageCircle className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-gray-900 leading-tight">Messages</h2>
                  <p className="text-xs text-gray-500">Direct Member Chat</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowNewChatModal(true)}
                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Chat</span>
              </button>
            </div>

            <div className="relative">
              <input
                type="text"
                value={searchFilter}
                onChange={e => setSearchFilter(e.target.value)}
                placeholder="Search conversations..."
                className="w-full bg-gray-50 border border-gray-200 rounded-lg pl-8 pr-3 py-2 text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-red-600 focus:bg-white transition-colors"
              />
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          {/* Chat List Scroll Area */}
          <div className="flex-1 overflow-y-auto divide-y divide-gray-200">
            {isLoadingChats ? (
              <div className="p-8 text-center text-gray-500 space-y-2">
                <Loader2 className="w-6 h-6 animate-spin text-gray-400 mx-auto" />
                <p className="text-xs font-medium">Loading conversations...</p>
              </div>
            ) : filteredChats.length === 0 ? (
              <div className="p-8 text-center text-gray-500 space-y-3">
                <div className="w-11 h-11 rounded-lg bg-white border border-gray-200 text-gray-400 flex items-center justify-center mx-auto">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-gray-800">No chats yet</p>
                  <p className="text-xs text-gray-500 mt-1 max-w-xs mx-auto">
                    Connect with any seller or bidder on AutoBid to discuss vehicles.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewChatModal(true)}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  Start a Chat
                </button>
              </div>
            ) : (
              filteredChats.map((chat) => {
                const other = getOtherParticipant(chat);
                const isActive = activeChat?.id === chat.id;
                const unread = chat.unreadCount ? chat.unreadCount[currentUser.id] || 0 : 0;

                return (
                  <div
                    key={chat.id}
                    onClick={() => setActiveChat(chat)}
                    className={`p-3.5 flex items-center gap-3 cursor-pointer transition-colors ${
                      isActive ? 'bg-white' : 'hover:bg-gray-100/70'
                    }`}
                  >
                    <div className="relative shrink-0">
                      {other.avatarUrl ? (
                        <img
                          src={other.avatarUrl}
                          alt={other.username}
                          className="w-10 h-10 rounded-full object-cover border border-gray-200"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-gray-900 text-white font-semibold text-sm flex items-center justify-center">
                          {other.username.charAt(0).toUpperCase()}
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-xs truncate ${isActive ? 'font-bold text-gray-900' : 'font-semibold text-gray-900'}`}>
                          @{other.username}
                        </span>
                        <span className="text-xs text-gray-400 whitespace-nowrap tabular-nums">
                          {formatTimestamp(chat.lastMessageTimestamp || chat.updatedAt)}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 truncate mt-0.5">
                        {chat.lastMessage || 'Tap to start conversation'}
                      </p>
                    </div>

                    {unread > 0 && (
                      <span className="w-5 h-5 rounded-full bg-red-600 text-white text-xs font-semibold flex items-center justify-center shrink-0 tabular-nums">
                        {unread}
                      </span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: ACTIVE CONVERSATION */}
        <div
          className={`flex-1 flex flex-col ${
            isProtectedChatView ? 'bg-emerald-50/40' : 'bg-white'
          } ${!activeChat ? 'hidden md:flex' : 'flex'}`}
        >
          {activeChat ? (
            <>
              {(() => {
                const other = getOtherParticipant(activeChat);
                return (
                  <div
                    className={`px-4 py-3 border-b flex items-center justify-between gap-2 ${
                      isProtectedChatView
                        ? 'bg-emerald-100/80 border-emerald-300'
                        : 'bg-white border-gray-200'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => setActiveChat(null)}
                        aria-label="Back to chats"
                        className="md:hidden p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors cursor-pointer"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>

                      <div
                        className="flex items-center gap-2.5 cursor-pointer hover:opacity-85 transition-opacity min-w-0"
                        onClick={async () => {
                          if (!onViewProfile) return;
                          const targetUserObj = allUsers.find(u => u.id === other.id) || (await fetchUserById(other.id));
                          if (targetUserObj) {
                            onViewProfile(targetUserObj);
                          }
                        }}
                      >
                        {other.avatarUrl ? (
                          <img
                            src={other.avatarUrl}
                            alt={other.username}
                            className="w-9 h-9 rounded-full object-cover border border-gray-200 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-gray-900 text-white font-semibold text-sm flex items-center justify-center shrink-0">
                            {other.username.charAt(0).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-sm text-gray-900 truncate">@{other.username}</span>
                            <span className="text-xs text-gray-500">· Verified</span>
                          </div>
                          {isProtectedChatView ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-900">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              <span className="truncate">{PROTECTED_MODE_BADGE_TEXT}</span>
                            </span>
                          ) : (
                            <span className="text-xs text-emerald-600 font-medium block">Active Member</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={(currentUser.blockedUserIds || []).includes(other.id)}
                      onClick={openTransferModal}
                      title="Transfer funds to this user"
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <IndianRupee className="w-3.5 h-3.5" />
                      <span>Transfer Funds</span>
                    </button>
                  </div>
                );
              })()}

              {/* Linked Vehicle & Protection Bar (Scoping protection to THIS vehicle only) */}
              {activeChat.linkedVehicleId && (
                <div
                  className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs ${
                    isProtectedChatView
                      ? 'bg-emerald-100/60 border-emerald-300 text-emerald-950'
                      : 'bg-amber-50/70 border-amber-200 text-gray-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {activeChat.linkedVehicleImage ? (
                      <img
                        src={activeChat.linkedVehicleImage}
                        alt={activeChat.linkedVehicleTitle || 'Vehicle'}
                        className="w-10 h-8 rounded object-cover border border-gray-200 shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-8 rounded bg-gray-100 border border-gray-200 flex items-center justify-center shrink-0">
                        <Car className="w-4 h-4 text-gray-500" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold truncate">
                        {activeChat.linkedVehicleTitle || 'Selected Vehicle'}
                      </div>
                      <div className="text-[11px] text-gray-600 tabular-nums flex flex-wrap items-center gap-2">
                        {Number(activeChat.linkedVehiclePrice || 0) > 0 && (
                          <span>Price: ₹{Number(activeChat.linkedVehiclePrice).toLocaleString('en-IN')}</span>
                        )}
                        {isProtectedChatView ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-800">
                            <ShieldCheck className="w-3 h-3" />
                            <span>{PROTECTED_MODE_BADGE_TEXT}</span>
                          </span>
                        ) : (
                          <span className="text-amber-800 font-medium">Unprotected · Either party can pay 0.047%</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isProtectedChatView ? (
                      onOpenDealById && (
                        <button
                          type="button"
                          onClick={() => onOpenDealById(activeChat.linkedVehicleId!)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                        >
                          Open Deal
                        </button>
                      )
                    ) : insufficientLinkedFee ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('wallet')}
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        <span>Add money to wallet</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={payingProtection}
                        onClick={() => void handlePayLinkedVehicleFee()}
                        className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        {payingProtection ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5" />
                        )}
                        <span>
                          Pay 0.047% for deal protection
                          {effectiveLinkedFee > 0 ? ` (₹${effectiveLinkedFee.toLocaleString('en-IN')})` : ''}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={linkingVehicleId === '__unlink__'}
                      onClick={() => void handleLinkVehicle(null)}
                      className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 font-medium cursor-pointer"
                    >
                      Unlink
                    </button>
                  </div>
                </div>
              )}

              {/* Messages Feed */}
              <div
                className={`flex-1 overflow-y-auto p-4 space-y-3 ${
                  isProtectedChatView ? 'bg-emerald-50/50' : 'bg-gray-50/40'
                }`}
              >
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center p-6 text-gray-500 space-y-2">
                    <MessageCircle className="w-8 h-8 text-gray-400" />
                    <p className="text-sm font-semibold text-gray-800">Start the conversation</p>
                    <p className="text-xs text-gray-500 max-w-xs">
                      Send a message or record a voice note.
                    </p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMe = msg.senderId === currentUser.id;
                    const suggested: DirectChatSuggestedVehicle[] = Array.isArray(msg.suggestedVehicles)
                      ? msg.suggestedVehicles
                      : [];

                    return (
                      <div key={msg.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                        {msg.type === 'fund_transfer' ? (
                          <div
                            className={`p-4 rounded-lg max-w-sm border ${
                              isMe
                                ? 'bg-emerald-50 border-emerald-200 text-gray-900'
                                : 'bg-white border-emerald-200 text-gray-900'
                            }`}
                          >
                            <div className="flex items-center gap-2 mb-2">
                              <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                                <IndianRupee className="w-4 h-4" />
                              </div>
                              <div>
                                <span className="text-xs font-semibold text-emerald-800 block">
                                  INR Wallet Transfer
                                </span>
                                <span className="text-xs text-gray-700">
                                  {isMe ? `Sent to @${msg.recipientUsername}` : `Received from @${msg.senderUsername}`}
                                </span>
                              </div>
                            </div>
                            <div className="my-2 p-2.5 rounded-lg bg-white border border-emerald-200 flex items-baseline justify-between">
                              <span className="text-xs text-gray-500">Amount</span>
                              <span className="text-xl font-bold text-gray-900 tabular-nums">
                                ₹{(msg.transferAmount || 0).toLocaleString()}
                              </span>
                            </div>
                            {msg.transferNote && (
                              <p className="text-xs text-gray-600 mb-2">"{msg.transferNote}"</p>
                            )}
                            <div className="flex items-center justify-between text-xs text-gray-500 pt-2 border-t border-emerald-200">
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <Check className="w-3 h-3" />
                                Credited to Wallet
                              </span>
                              <span className="tabular-nums">{formatTimestamp(msg.timestamp)}</span>
                            </div>
                          </div>
                        ) : msg.type === 'voice' ? (
                          <div
                            className={`p-3 rounded-lg max-w-xs sm:max-w-sm flex items-center gap-3 ${
                              isMe
                                ? isProtectedChatView
                                  ? 'bg-emerald-800 text-white'
                                  : 'bg-gray-900 text-white'
                                : 'bg-white border border-gray-200 text-gray-900'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => togglePlayAudio(msg.id, msg.audioData)}
                              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                isMe
                                  ? 'bg-white text-gray-900 hover:bg-gray-100'
                                  : 'bg-gray-900 text-white hover:bg-black'
                              }`}
                            >
                              {playingMessageId === msg.id ? (
                                <Pause className="w-4 h-4" />
                              ) : (
                                <Play className="w-4 h-4 ml-0.5" />
                              )}
                            </button>

                            <div className="flex-1 min-w-[140px]">
                              <div className="flex items-center gap-1 h-5">
                                {[10, 18, 14, 20, 12, 18, 14, 20, 14, 12, 18, 12].map((h, i) => (
                                  <span
                                    key={i}
                                    style={{ height: `${h}px` }}
                                    className={`w-1 rounded-full ${
                                      playingMessageId === msg.id
                                        ? isMe
                                          ? 'bg-white animate-pulse'
                                          : 'bg-red-600 animate-pulse'
                                        : isMe
                                        ? 'bg-white/40'
                                        : 'bg-gray-300'
                                    }`}
                                  />
                                ))}
                              </div>
                              <div className="flex items-center justify-between text-xs mt-1 opacity-80 tabular-nums">
                                <span>Voice ({formatTime(msg.audioDuration || 0)})</span>
                                <span>{formatTimestamp(msg.timestamp)}</span>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div
                            className={`px-3.5 py-2.5 rounded-lg max-w-sm sm:max-w-md text-xs sm:text-sm leading-relaxed ${
                              isMe
                                ? isProtectedChatView
                                  ? 'bg-emerald-800 text-white'
                                  : 'bg-gray-900 text-white'
                                : isProtectedChatView
                                ? 'bg-white border border-emerald-200 text-gray-900'
                                : 'bg-white border border-gray-200 text-gray-900'
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                            <span
                              className={`text-[10px] block text-right mt-1 tabular-nums ${
                                isMe ? 'text-gray-200' : 'text-gray-400'
                              }`}
                            >
                              {formatTimestamp(msg.timestamp)}
                            </span>
                          </div>
                        )}

                        {/* Smart Vehicle Picker attached by server AI when buying intent is detected */}
                        {suggested.length > 0 && (
                          <div className="mt-2 max-w-md w-full bg-white border border-gray-200 rounded-lg p-3 shadow-xs space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-gray-900 inline-flex items-center gap-1.5">
                                <Car className="w-3.5 h-3.5 text-red-600" />
                                <span>Select the vehicle you want to discuss</span>
                              </span>
                              <span className="text-[11px] text-gray-500">Seller's listings</span>
                            </div>
                            <div className="space-y-1.5 max-h-52 overflow-y-auto">
                              {suggested.map((sv) => {
                                const isLinkedHere = activeChat.linkedVehicleId === sv.id;
                                const isLinking = linkingVehicleId === sv.id;
                                return (
                                  <button
                                    key={sv.id}
                                    type="button"
                                    disabled={Boolean(linkingVehicleId)}
                                    onClick={() => void handleLinkVehicle(sv.id)}
                                    className={`w-full text-left p-2 rounded-lg border flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                                      isLinkedHere
                                        ? 'bg-emerald-50 border-emerald-300'
                                        : 'bg-gray-50 hover:bg-gray-100 border-gray-200'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      {sv.image ? (
                                        <img
                                          src={sv.image}
                                          alt={sv.title}
                                          className="w-11 h-9 rounded object-cover border border-gray-200 shrink-0"
                                        />
                                      ) : (
                                        <div className="w-11 h-9 rounded bg-gray-200 shrink-0" />
                                      )}
                                      <div className="min-w-0">
                                        <div className="text-xs font-semibold text-gray-900 truncate">
                                          {sv.title}
                                        </div>
                                        <div className="text-[11px] text-gray-600 tabular-nums">
                                          ₹{Number(sv.price || 0).toLocaleString('en-IN')} · {sv.status}
                                        </div>
                                      </div>
                                    </div>
                                    <span
                                      className={`text-[11px] font-semibold px-2.5 py-1 rounded shrink-0 ${
                                        isLinkedHere
                                          ? 'bg-emerald-700 text-white'
                                          : 'bg-gray-900 text-white'
                                      }`}
                                    >
                                      {isLinking ? 'Linking...' : isLinkedHere ? 'Linked' : 'Select'}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Recording Banner */}
              {isRecording && (
                <div className="px-4 py-2.5 bg-red-50 border-t border-red-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse" />
                    <span className="text-xs font-semibold text-red-700">Recording Voice Message</span>
                    <span className="text-xs font-mono font-semibold text-red-900 tabular-nums">
                      {formatTime(recordingSeconds)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={cancelRecording}
                      className="px-2.5 py-1 text-xs text-red-600 hover:text-red-800 font-medium cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={stopAndSendRecording}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                    >
                      <span>Send Voice</span>
                      <Send className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              )}

              {/* Recording Error */}
              {recordingError && (
                <div className="px-4 py-2 bg-red-50 text-red-800 text-xs border-t border-red-200 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                    <span>{recordingError}</span>
                  </span>
                  <button type="button" onClick={() => setRecordingError('')} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Gate / Server Error */}
              {chatGateError && (
                <div className="px-4 py-2.5 bg-amber-50 text-amber-900 text-xs border-t border-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 flex-1">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>{chatGateError.text}</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {(chatGateError.isInsufficientFunds || chatGateError.isFeeGate) && (
                      <button
                        type="button"
                        onClick={() => onNavigate('wallet')}
                        className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-semibold text-[11px] cursor-pointer"
                      >
                        Add money to wallet
                      </button>
                    )}
                    <button type="button" onClick={() => setChatGateError(null)} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {/* Input Area */}
              {activeChat && (currentUser.blockedUserIds || []).includes(getOtherParticipant(activeChat).id) ? (
                <div className="p-3.5 border-t border-gray-200 bg-red-50/70 text-center text-xs text-red-700 font-medium">
                  You have blocked @{getOtherParticipant(activeChat).username}. Unblock them from their profile or Settings → Blocked Users to resume messaging.
                </div>
              ) : (
                <form
                  onSubmit={handleSendMessage}
                  className={`p-3 border-t flex items-center gap-2 ${
                    isProtectedChatView
                      ? 'bg-emerald-50 border-emerald-200'
                      : 'bg-white border-gray-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={isRecording ? stopAndSendRecording : startRecording}
                    title={isRecording ? 'Stop & Send Recording' : 'Record Voice Message'}
                    className={`p-2.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                      isRecording
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-gray-50 hover:bg-gray-100 text-gray-700 border-gray-200'
                    }`}
                  >
                    <Mic className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={openTransferModal}
                    title="Send Funds in Chat"
                    aria-label="Send Funds in Chat"
                    className="p-2.5 rounded-lg border bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200 transition-colors cursor-pointer shrink-0 disabled:opacity-40"
                  >
                    <IndianRupee className="w-4 h-4" />
                  </button>

                  <input
                    type="text"
                    value={messageText}
                    onChange={e => setMessageText(e.target.value)}
                    placeholder="Type a message..."
                    disabled={isRecording}
                    className="flex-1 bg-white border border-gray-200 rounded-lg px-3.5 py-2 text-xs sm:text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-red-600 transition-colors"
                  />

                  <button
                    type="submit"
                    disabled={!messageText.trim() || isSending}
                    aria-label="Send message"
                    className={`px-4 py-2 rounded-lg disabled:opacity-40 text-white text-xs font-semibold transition-colors flex items-center justify-center shrink-0 cursor-pointer ${
                      isProtectedChatView ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-red-600 hover:bg-red-700'
                    }`}
                  >
                    {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  </button>
                </form>
              )}
            </>
          ) : (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center text-gray-500 space-y-3">
              <div className="w-12 h-12 rounded-lg bg-gray-100 border border-gray-200 text-gray-600 flex items-center justify-center">
                <MessageCircle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-gray-900">Select a Conversation</h3>
                <p className="text-xs text-gray-500 mt-1 max-w-sm">
                  Choose a conversation on the left or start a new chat with any buyer or seller on AutoBid.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewChatModal(true)}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Start New Chat
              </button>
            </div>
          )}
        </div>
      </div>

      {/* MODAL 2: NEW CHAT */}
      {showNewChatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-xs" onClick={() => setShowNewChatModal(false)} />
          <div className="relative bg-white rounded-lg p-6 max-w-md w-full shadow-lg border border-gray-200 flex flex-col max-h-[80vh]">
            <div className="flex items-center justify-between pb-3 border-b border-gray-200">
              <h3 className="text-base font-bold text-gray-900">Start a New Chat</h3>
              <button
                type="button"
                onClick={() => setShowNewChatModal(false)}
                className="text-gray-500 hover:text-gray-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="my-3 relative">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearchQuery}
                onChange={e => setUserSearchQuery(e.target.value)}
                placeholder="Search username or name..."
                className="w-full bg-gray-50 border border-gray-200 rounded-lg pl-8 pr-3 py-2 text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-red-600"
              />
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-gray-200">
              {availableUsersToChat.length === 0 ? (
                <div className="p-6 text-center text-gray-500 text-xs">
                  No users found matching "{userSearchQuery}".
                </div>
              ) : (
                availableUsersToChat.map((user) => (
                  <div
                    key={user.id}
                    onClick={() => startChatWithUser(user)}
                    className="p-3 flex items-center justify-between hover:bg-gray-50 rounded-lg cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5">
                      {user.avatarUrl ? (
                        <img
                          src={user.avatarUrl}
                          alt={user.username}
                          className="w-9 h-9 rounded-full object-cover border border-gray-200"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-gray-900 text-white font-semibold text-xs flex items-center justify-center">
                          {user.username.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <span className="font-semibold text-xs text-gray-900 block">@{user.username}</span>
                        <span className="text-xs text-gray-500">{user.fullName || 'AutoBid Member'}</span>
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-red-600 inline-flex items-center gap-1">
                      <span>Chat</span>
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: IN-CHAT FUND TRANSFER */}
      {showTransferModal && activeChat && (() => {
        const recipient = getOtherParticipant(activeChat);
        const walletBalance = Number(currentUser.deposits) || 0;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/50 backdrop-blur-xs"
              onClick={() => { if (!isTransferringFunds) setShowTransferModal(false); }}
            />
            <div className="relative bg-white rounded-xl p-5 sm:p-6 max-w-md w-full shadow-lg border border-gray-200 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-gray-200">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                    <IndianRupee className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-gray-900">Transfer Funds in Chat</h3>
                    <p className="text-xs text-gray-500">Sending to @{recipient.username}</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isTransferringFunds}
                  onClick={() => setShowTransferModal(false)}
                  className="text-gray-500 hover:text-gray-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 flex items-center justify-between text-xs">
                <span className="text-gray-600 font-medium">Available Wallet Balance</span>
                <span className="font-bold text-gray-900 tabular-nums text-sm">
                  ₹{walletBalance.toLocaleString()}
                </span>
              </div>

              {transferFeedback && (
                <div
                  className={`p-3 rounded-lg text-xs font-medium border ${
                    transferFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {transferFeedback.text}
                </div>
              )}

              <form onSubmit={handleInChatTransfer} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1.5">Amount (INR) *</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500">₹</span>
                    <input
                      type="number"
                      min={1}
                      max={50000}
                      step={1}
                      required
                      disabled={isTransferringFunds}
                      value={transferAmountInput}
                      onChange={(e) => setTransferAmountInput(e.target.value)}
                      placeholder="Enter amount (₹1 – ₹50,000)"
                      className="w-full pl-7 pr-3 py-2.5 bg-white border border-gray-200 rounded-lg text-xs sm:text-sm text-gray-900 tabular-nums focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[500, 1000, 5000, 10000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={isTransferringFunds}
                        onClick={() => setTransferAmountInput(String(preset))}
                        className="px-2.5 py-1 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-800 text-[11px] font-semibold tabular-nums cursor-pointer"
                      >
                        ₹{preset.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1.5">Note (Optional)</label>
                  <input
                    type="text"
                    maxLength={140}
                    disabled={isTransferringFunds}
                    value={transferNoteInput}
                    onChange={(e) => setTransferNoteInput(e.target.value)}
                    placeholder="e.g. Booking token, advance settlement"
                    className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs text-gray-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isTransferringFunds}
                    onClick={() => setShowTransferModal(false)}
                    className="flex-1 py-2.5 px-3 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isTransferringFunds || !transferAmountInput}
                    className="flex-1 py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {isTransferringFunds ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Transferring...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>Send Funds</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* One-time Unprotected Chat Risk Modal */}
      <UnprotectedRiskModal
        isOpen={showRiskModal}
        fee={effectiveLinkedFee}
        vehicleTitle={activeChat?.linkedVehicleTitle}
        availableBalance={availableBal}
        isPaying={payingProtection}
        onClose={() => setShowRiskModal(false)}
        onPayProtection={
          activeChat?.linkedVehicleId
            ? handlePayLinkedVehicleFee
            : undefined
        }
        onNavigateWallet={() => onNavigate('wallet')}
        onContinueUnprotected={() => handleAcknowledgeUnprotectedRisk(pendingResendText || undefined)}
      />

      {/* Mode-specific Contact Caution Modal */}
      <ContactCautionModal
        isOpen={cautionModal.open}
        protectedMode={cautionModal.protectedMode}
        customMessage={cautionModal.message}
        onClose={() => setCautionModal((prev) => ({ ...prev, open: false }))}
        onUnderstand={async () => {
          if (pendingResendText.trim()) {
            const toSend = pendingResendText.trim();
            setPendingResendText('');
            await submitTextMessage(toSend, { riskAck: true, cautionAck: true });
          }
        }}
      />
    </div>
  );
};
