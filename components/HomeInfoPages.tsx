import React, { useState, useEffect, useRef } from 'react';
import { User, SupportChat, ChatMessage } from '../types';
import {
  auth,
  db,
  collection,
  addDoc,
  getDocs,
  query,
  where,
  orderBy,
  onSnapshot,
  updateDoc,
  doc,
} from '../firebase';
import { authFetch } from '../utils/apiClient';
import {
  PRIORITY_CALL_SUBJECTS,
  generateRandomTicketId,
  getAvailableCallTimeSlots,
  toLocalDateInputString,
  getTomorrowLocalDateString,
  formatTicketDisplayId,
} from '../utils/ticketHelpers';

export type InfoSectionType = 'terms' | 'privacy' | 'cookies' | 'help_center' | 'faq' | 'help' | 'contact';

interface HomeInfoPagesProps {
  currentUser?: User | null;
  activeSection?: InfoSectionType;
  onSectionChange?: (section: InfoSectionType) => void;
  onNavigate?: (view: string) => void;
  onOpenVerification?: () => void;
  onJoinAuction?: () => void;
  onTodaysAuctions?: () => void;
  onAuctionCalendar?: () => void;
  onOpenAiAgent?: () => void;
  onOpenViewTickets?: () => void;
  embeddedInSettings?: boolean;
  onBackToMenu?: () => void;
}

export const HomeInfoPages: React.FC<HomeInfoPagesProps> = ({
  currentUser,
  activeSection = 'help_center',
  onSectionChange,
  onNavigate,
  onOpenVerification,
  onJoinAuction,
  onTodaysAuctions,
  onAuctionCalendar,
  onOpenAiAgent,
  onOpenViewTickets,
  embeddedInSettings = false,
  onBackToMenu
}) => {
  const [currentTab, setCurrentTab] = useState<InfoSectionType>(activeSection);

  // Sync if prop changes
  useEffect(() => {
    if (activeSection) {
      setCurrentTab(activeSection);
    }
  }, [activeSection]);

  const handleTabClick = (tab: InfoSectionType) => {
    setCurrentTab(tab);
    if (onSectionChange) {
      onSectionChange(tab);
    }
    // Smooth scroll to the info container
    const el = document.getElementById('info-pages-section');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // FAQ State
  const [faqCategory, setFaqCategory] = useState<'all' | 'bidding' | 'selling' | 'payments' | 'safety'>('all');
  const [faqSearch, setFaqSearch] = useState('');
  const [expandedFaqId, setExpandedFaqId] = useState<number | null>(1);

  // Help Centre search
  const [helpSearch, setHelpSearch] = useState('');

  // Contact Form State
  const [contactName, setContactName] = useState(currentUser?.fullName || currentUser?.username || '');
  const [contactEmail, setContactEmail] = useState(currentUser?.email || '');
  const [contactPhone, setContactPhone] = useState('');
  const [contactSubject, setContactSubject] = useState('Live Bidding Assistance');
  const [contactMessage, setContactMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Email Inquiry Selection State
  const [selectedSupportEmail, setSelectedSupportEmail] = useState<'support@auksion.store' | 'information@auksion.store'>('support@auksion.store');

  // Priority Call Request Mini-Page State
  const [showCallModal, setShowCallModal] = useState(false);
  const [callName, setCallName] = useState(currentUser?.fullName || currentUser?.username || '');
  const [callPhone, setCallPhone] = useState(currentUser?.phoneNumber || '');
  const [callSubject, setCallSubject] = useState('');
  const [callContent, setCallContent] = useState('');
  const [callDate, setCallDate] = useState(() => {
    const today = toLocalDateInputString();
    return getAvailableCallTimeSlots(today).length > 0 ? today : getTomorrowLocalDateString();
  });
  const [callTimeSlot, setCallTimeSlot] = useState(() => {
    const today = toLocalDateInputString();
    const todaySlots = getAvailableCallTimeSlots(today);
    if (todaySlots.length > 0) return todaySlots[0].value;
    const tomorrowSlots = getAvailableCallTimeSlots(getTomorrowLocalDateString());
    return tomorrowSlots[0]?.value || '7AM-8AM';
  });
  const [isSubmittingCall, setIsSubmittingCall] = useState(false);
  const [callSuccessTicket, setCallSuccessTicket] = useState<{
    ticketNumber: string;
    scheduledDate: string;
    scheduledTimeSlot: string;
    phoneNumber: string;
  } | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  const [ongoingCallRequest, setOngoingCallRequest] = useState<any | null>(null);

  // Inline Live Chat State inside Contact Us
  const [inlineChatOpen, setInlineChatOpen] = useState(false);
  const [inlineChat, setInlineChat] = useState<SupportChat | null>(null);
  const [inlineChatMessages, setInlineChatMessages] = useState<ChatMessage[]>([]);
  const [inlineMsgInput, setInlineMsgInput] = useState('');
  const [inlineChatError, setInlineChatError] = useState<string | null>(null);
  const [isStartingInlineChat, setIsStartingInlineChat] = useState(false);
  const inlineMessagesEndRef = useRef<HTMLDivElement>(null);

  // Direct Raise Ticket State inside Contact Us
  const [raiseCategory, setRaiseCategory] = useState('amount_related');
  const [raiseSubject, setRaiseSubject] = useState('');
  const [raiseDesc, setRaiseDesc] = useState('');
  const [isSubmittingRaiseTicket, setIsSubmittingRaiseTicket] = useState(false);
  const [raiseTicketSuccess, setRaiseTicketSuccess] = useState<string | null>(null);
  const [raiseTicketError, setRaiseTicketError] = useState<string | null>(null);

  useEffect(() => {
    if (currentUser) {
      if (!contactName) setContactName(currentUser.fullName || currentUser.username || '');
      if (!contactEmail) setContactEmail(currentUser.email || '');
      if (!callName) setCallName(currentUser.fullName || currentUser.username || '');
      if (!callPhone && currentUser.phoneNumber) setCallPhone(currentUser.phoneNumber);
    }
  }, [currentUser?.id]);

  // Check if user has an ongoing priority call request
  useEffect(() => {
    if (!currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setOngoingCallRequest(null);
      return;
    }
    const q = query(
      collection(db, 'tickets'),
      where('userId', '==', currentUser.id)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const activeCall = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as any))
          .find((t) => t.ticketType === 'priority_call' && (t.status === 'open' || t.status === 'active'));
        setOngoingCallRequest(activeCall || null);
      },
      () => {}
    );
    return () => unsub();
  }, [currentUser?.id]);

  // Keep callTimeSlot valid whenever callDate changes
  const availableCallSlots = getAvailableCallTimeSlots(callDate);
  useEffect(() => {
    if (availableCallSlots.length > 0) {
      const stillValid = availableCallSlots.some((s) => s.value === callTimeSlot);
      if (!stillValid) {
        setCallTimeSlot(availableCallSlots[0].value);
      }
    } else if (callTimeSlot) {
      setCallTimeSlot('');
    }
  }, [callDate, availableCallSlots.length]);

  // Inline Live Chat thread listener
  useEffect(() => {
    if (!inlineChatOpen || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      return;
    }
    const q = query(
      collection(db, 'support_chats'),
      where('userId', '==', currentUser.id),
      where('status', 'in', ['open', 'active'])
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        if (!snap.empty) {
          const c = { id: snap.docs[0].id, ...snap.docs[0].data() } as SupportChat;
          setInlineChat(c);
          if (c.unreadCountUser && c.unreadCountUser > 0) {
            updateDoc(doc(db, 'support_chats', c.id), { unreadCountUser: 0 }).catch(() => {});
          }
        } else {
          setInlineChat(null);
          setInlineChatMessages([]);
        }
      },
      (err) => {
        console.error('Inline chat fetch error:', err);
        setInlineChatError('Unable to load live chat right now.');
      }
    );
    return () => unsub();
  }, [inlineChatOpen, currentUser?.id]);

  // Inline Live Chat messages listener
  useEffect(() => {
    if (!inlineChatOpen || !inlineChat?.id || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      return;
    }
    let activeUnsub: (() => void) | null = null;
    let disposed = false;

    const subscribeFallback = () => {
      if (disposed) return;
      const fq = query(
        collection(db, 'support_chats', inlineChat.id, 'messages'),
        where('chatOwnerId', '==', currentUser.id)
      );
      activeUnsub = onSnapshot(
        fq,
        (snap) => {
          const msgs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as ChatMessage))
            .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
          setInlineChatMessages(msgs);
          setTimeout(() => inlineMessagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
        },
        () => setInlineChatError('Unable to fetch messages due to permissions.')
      );
    };

    const pq = query(
      collection(db, 'support_chats', inlineChat.id, 'messages'),
      orderBy('timestamp', 'asc')
    );
    activeUnsub = onSnapshot(
      pq,
      (snap) => {
        const msgs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ChatMessage));
        setInlineChatMessages(msgs);
        setTimeout(() => inlineMessagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
      },
      (err: any) => {
        if (err?.code === 'permission-denied') {
          if (activeUnsub) {
            activeUnsub();
            activeUnsub = null;
          }
          subscribeFallback();
        }
      }
    );

    return () => {
      disposed = true;
      if (activeUnsub) activeUnsub();
    };
  }, [inlineChatOpen, inlineChat?.id, currentUser?.id]);

  const handleStartInlineChat = async () => {
    if (!currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setInlineChatError('Please sign in to start a live chat conversation.');
      setInlineChatOpen(true);
      return;
    }
    setInlineChatError(null);
    setInlineChatOpen(true);
    if (inlineChat || isStartingInlineChat) return;

    setIsStartingInlineChat(true);
    try {
      const existingSnap = await getDocs(
        query(
          collection(db, 'support_chats'),
          where('userId', '==', currentUser.id),
          where('status', 'in', ['open', 'active'])
        )
      );
      if (!existingSnap.empty) {
        const existingChat = { id: existingSnap.docs[0].id, ...existingSnap.docs[0].data() } as SupportChat;
        setInlineChat(existingChat);
        return;
      }
      const ticketNumber = generateRandomTicketId(8);
      const newChat = {
        ticketNumber,
        userId: currentUser.id,
        username: currentUser.username,
        status: 'open',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        unreadCountAdmin: 0,
        unreadCountUser: 0,
      };
      const res = await addDoc(collection(db, 'support_chats'), newChat);
      setInlineChat({ id: res.id, ...newChat } as SupportChat);
    } catch (err: any) {
      setInlineChatError(err?.message || 'Unable to start live chat.');
    } finally {
      setIsStartingInlineChat(false);
    }
  };

  const handleSendInlineMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineMsgInput.trim() || !inlineChat || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) return;
    const text = inlineMsgInput.trim();
    setInlineMsgInput('');
    setInlineChatError(null);
    try {
      await addDoc(collection(db, 'support_chats', inlineChat.id, 'messages'), {
        chatId: inlineChat.id,
        chatOwnerId: inlineChat.userId || currentUser.id,
        senderId: currentUser.id,
        senderRole: 'user',
        text,
        timestamp: Date.now(),
      });
      await updateDoc(doc(db, 'support_chats', inlineChat.id), {
        updatedAt: Date.now(),
        unreadCountAdmin: (inlineChat.unreadCountAdmin || 0) + 1,
        status: 'open',
        lastMessage: text.slice(0, 200),
      }).catch(() => {});
    } catch (err: any) {
      setInlineMsgInput(text);
      setInlineChatError(err?.message || 'Failed to send message.');
    }
  };

  const handleCallRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCallError(null);
    if (!callName.trim() || !callPhone.trim() || !callContent.trim()) {
      setCallError('Please fill in your name, phone number to receive a call on, and issue details.');
      return;
    }
    if (!callDate || !callTimeSlot) {
      setCallError('Please select a valid date and available call time window (7AM - 11PM, min 4 hours lead time today).');
      return;
    }
    setIsSubmittingCall(true);
    try {
      let ticketNumber = generateRandomTicketId(8);
      const chosenSubject = callSubject.trim() || 'Priority Callback Request';
      if (currentUser?.id && auth.currentUser?.uid === currentUser.id) {
        await addDoc(collection(db, 'tickets'), {
          ticketNumber,
          ticketType: 'priority_call',
          userId: currentUser.id,
          username: currentUser.username || callName.trim(),
          userEmail: currentUser.email || '',
          callerName: callName.trim(),
          phoneNumber: callPhone.trim(),
          category: 'priority_call',
          subject: chosenSubject,
          description: callContent.trim(),
          scheduledDate: callDate,
          scheduledTimeSlot: callTimeSlot,
          status: 'open',
          createdAt: Date.now(),
        });
      } else {
        const res = await fetch('/api/inquiries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ticketType: 'priority_call',
            name: callName.trim(),
            email: currentUser?.email || 'guest@auksion.store',
            phone: callPhone.trim(),
            subject: chosenSubject,
            message: callContent.trim(),
            scheduledDate: callDate,
            scheduledTimeSlot: callTimeSlot,
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Failed to submit priority call request.');
        }
        if (data.ticketNumber) {
          ticketNumber = data.ticketNumber;
        }
      }

      setCallSuccessTicket({
        ticketNumber,
        scheduledDate: callDate,
        scheduledTimeSlot: callTimeSlot,
        phoneNumber: callPhone.trim(),
      });
      setCallContent('');
    } catch (err: any) {
      console.error('Error submitting call request:', err);
      setCallError(err?.message || 'Failed to submit priority call request. Please try again.');
    } finally {
      setIsSubmittingCall(false);
    }
  };

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactName.trim() || !contactEmail.trim() || !contactMessage.trim()) {
      setSubmitError('Please fill in your name, email, and message details.');
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const sender = currentUser?.id && auth.currentUser?.uid === currentUser.id ? authFetch : fetch;
      const res = await sender('/api/inquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketType: 'contact_inquiry',
          name: contactName.trim(),
          email: contactEmail.trim(),
          phone: contactPhone.trim() || 'N/A',
          subject: contactSubject,
          message: contactMessage.trim(),
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Unable to submit inquiry right now.');
      }
      setSubmitSuccess(data.ticketNumber || generateRandomTicketId(8));
      setContactMessage('');
    } catch (err: any) {
      console.error('Error submitting contact form:', err);
      setSubmitError(err?.message || 'Unable to submit inquiry right now. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRaiseTicketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRaiseTicketError(null);
    if (!currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setRaiseTicketError('Please sign in to submit a support ticket.');
      return;
    }
    if (!raiseSubject.trim() || !raiseDesc.trim()) {
      setRaiseTicketError('Please enter both a subject and description.');
      return;
    }
    setIsSubmittingRaiseTicket(true);
    try {
      const ticketNumber = generateRandomTicketId(8);
      await addDoc(collection(db, 'tickets'), {
        ticketNumber,
        ticketType: 'raised_ticket',
        userId: currentUser.id,
        username: currentUser.username || '',
        userEmail: currentUser.email || '',
        category: raiseCategory,
        subject: raiseSubject.trim(),
        description: raiseDesc.trim(),
        status: 'open',
        createdAt: Date.now(),
      });
      setRaiseSubject('');
      setRaiseDesc('');
      setRaiseCategory('amount_related');
      setRaiseTicketSuccess(ticketNumber);
    } catch (err: any) {
      setRaiseTicketError(err?.message || 'Error creating ticket. Please try again.');
    } finally {
      setIsSubmittingRaiseTicket(false);
    }
  };

  const faqItems = [
    {
      id: 1,
      category: 'bidding',
      question: 'How do live vehicle auctions work on AutoBid?',
      answer: 'Live auctions run in real-time. Each vehicle has a scheduled start time and dynamic countdown clock. Once live, registered and verified members can place real-time bids. Any bid placed during the final 30 seconds automatically resets the timer by 30 seconds to prevent sniping and ensure fair bidding for all buyers.'
    },
    {
      id: 2,
      category: 'bidding',
      question: 'What is the minimum wallet balance or deposit required to bid?',
      answer: 'To ensure transaction integrity, bidders must hold a nominal deposit or maintain adequate wallet balance (minimum ₹5,000 or 5% of your intended maximum bid). If you win, the deposit is credited toward your vehicle purchase. If outbid, your virtual wallet balance remains intact for future auctions and platform services.'
    },
    {
      id: 3,
      category: 'bidding',
      question: 'Can I cancel or retract a bid once submitted?',
      answer: 'No. All bids placed during live and upcoming auctions are legally binding contractual commitments. Please inspect vehicle photos, odometer readings, inspection condition reports, and title status before confirming your bid.'
    },
    {
      id: 4,
      category: 'selling',
      question: 'How do I list my vehicle for live auction or direct sale?',
      answer: 'Click the "Sell" button in the bottom navigation. Choose between "Live Auction" (with reserve price and scheduled live room) or "Direct Sale" (Sell Without Auction with fixed Buy-Now price). Enter the VIN, make, model, upload photos, provide RC registration card details, and submit for verification.'
    },
    {
      id: 5,
      category: 'selling',
      question: 'What platform fees does AutoBid charge sellers?',
      answer: 'AutoBid operates with industry-leading transparency. Listing standard vehicles is completely free. We charge a modest 0.1% platform commission on completed sales, automatically deducted only after successful transaction completion.'
    },
    {
      id: 6,
      category: 'payments',
      question: 'How does escrow payment protection work?',
      answer: 'When an auction concludes, the winning bidder deposits funds into AutoBid Secure Escrow. The seller is notified to facilitate vehicle handover, RC transfer, and keys. Funds are released to the seller only after the buyer confirms handover or 48 hours post-inspection with no reported discrepancies.'
    },
    {
      id: 8,
      category: 'safety',
      question: 'Why do I need to verify my identity (KYC)?',
      answer: 'Vehicle auctions deal with legally titled, high-value assets. To protect all community members from fraudulent bidding and stolen vehicles, both buyers and sellers must complete quick identity verification (PAN Card or National ID).'
    },
    {
      id: 9,
      category: 'safety',
      question: 'What happens if the vehicle condition does not match the description?',
      answer: 'AutoBid provides an Inconvenience & Discrepancy Protection policy. If an undisclosed major mechanical or title defect is discovered upon pickup, our arbitration team reviews the condition report, freezes escrow funds, and can issue full refunds plus inconvenience compensation.'
    }
  ];

  const filteredFaqs = faqItems.filter(item => {
    const matchesCat = faqCategory === 'all' || item.category === faqCategory;
    const matchesQuery = item.question.toLowerCase().includes(faqSearch.toLowerCase()) ||
                         item.answer.toLowerCase().includes(faqSearch.toLowerCase());
    return matchesCat && matchesQuery;
  });

  const helpTopics = [
    {
      title: 'Buying at Auction',
      icon: '🚗',
      description: 'Find your dream vehicle, participate in live countdowns, and master proxy bidding.',
      tags: ['Bidding', 'Countdown Clocks', 'Buyer Protection']
    },
    {
      title: 'Selling Your Vehicle',
      icon: '💰',
      description: 'Choose between scheduled live bidding or instant Direct Sale with zero upfront listing fees.',
      tags: ['Reserve Price', 'Direct Sale', 'RC Upload']
    },
    {
      title: 'Wallet & Escrow Security',
      icon: '🔒',
      description: 'Learn how our dual-lock escrow holds funds safely until vehicle title is transferred.',
      tags: ['Escrow Protection', 'CT Deposits', 'CT Collection']
    },
    {
      title: 'Verification & Badges',
      icon: '🛡️',
      description: 'Get your account verified with PAN or National ID to unlock unlimited live bidding.',
      tags: ['KYC Approval', 'Verified Seller', 'Trust Score']
    },
    {
      title: 'Vehicle Transport & Delivery',
      icon: '🚚',
      description: 'Nationwide logistics network delivers directly to your doorstep with full insurance coverage.',
      tags: ['Shipping Rates', 'Condition Reports', 'Pickup Hubs']
    },
    {
      title: 'Disputes & Claims',
      icon: '⚖️',
      description: 'File an inspection discrepancy claim with our 24/7 dedicated arbitration committee.',
      tags: ['48-hr Guarantee', 'Refunds', 'Inconvenience Policy']
    }
  ];

  const filteredHelpTopics = helpTopics.filter(t => 
    t.title.toLowerCase().includes(helpSearch.toLowerCase()) ||
    t.description.toLowerCase().includes(helpSearch.toLowerCase()) ||
    t.tags.some(tag => tag.toLowerCase().includes(helpSearch.toLowerCase()))
  );

  return (
    <section id="info-pages-section" className={embeddedInSettings ? "w-full max-w-full my-2 animate-fade-in-up" : "mt-14 mb-16 px-3 sm:px-6 max-w-7xl mx-auto"}>
      {/* Top Banner & Section Selector */}
      <div className="bg-gradient-to-br from-gray-900 via-slate-900 to-gray-800 rounded-3xl p-6 sm:p-8 text-white shadow-xl relative overflow-hidden border border-gray-700/50 mb-6">
        <div className="absolute -right-12 -bottom-12 w-80 h-80 bg-red-600/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -left-12 -top-12 w-80 h-80 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              {onBackToMenu && (
                <button
                  type="button"
                  onClick={onBackToMenu}
                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 backdrop-blur-md rounded-full text-xs font-semibold text-white transition border border-white/10"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" />
                  </svg>
                  <span>Back to Settings</span>
                </button>
              )}
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-white/10 backdrop-blur-md rounded-full text-xs font-semibold text-red-400 border border-white/10">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                AutoBid Resource & Legal Hub
              </div>
            </div>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              Customer Support, Guides & Policies
            </h2>
            <p className="mt-2 text-gray-300 text-sm max-w-2xl leading-relaxed">
              Explore answers to common questions, platform guidelines, buyer protection terms, legal agreements, and connect with our 24/7 support specialists.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {onTodaysAuctions && (
              <button
                type="button"
                onClick={onTodaysAuctions}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition shadow-md shadow-red-600/30 flex items-center gap-1.5"
              >
                <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                Today's Live Auctions
              </button>
            )}
            {onJoinAuction && (
              <button
                type="button"
                onClick={onJoinAuction}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:brightness-110 text-white text-xs font-bold transition shadow-md shadow-orange-500/30 flex items-center gap-1.5"
              >
                <span>⚡</span>
                Join Live Auction
              </button>
            )}
            {onAuctionCalendar && (
              <button
                type="button"
                onClick={onAuctionCalendar}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition border border-white/20 flex items-center gap-1.5"
              >
                <span>📅</span>
                Auction Calendar
              </button>
            )}
          </div>
        </div>

        {/* Tab Navigation Buttons */}
        <div className="mt-6 pt-5 border-t border-gray-700/60 flex items-center gap-2 overflow-x-auto pb-2 scrollbar-hide">
          {[
            { id: 'terms' as InfoSectionType, label: 'Legal Agreement & Terms', icon: '📄' },
            { id: 'privacy' as InfoSectionType, label: 'Privacy Policy', icon: '🔒' },
            { id: 'cookies' as InfoSectionType, label: 'Cookie Policy & Auto-Recovery', icon: '🍪' },
            { id: 'help_center' as InfoSectionType, label: 'Help Centre', icon: '🏢' },
            { id: 'faq' as InfoSectionType, label: "FAQ's", icon: '❓' },
            { id: 'help' as InfoSectionType, label: 'Help & Guides', icon: '💡' },
            { id: 'contact' as InfoSectionType, label: 'Contact Us', icon: '✉️' },
          ].map((tab) => {
            const isActive = currentTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => handleTabClick(tab.id)}
                className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap flex items-center gap-2 shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-red-600 text-white shadow-lg shadow-red-600/25 scale-105'
                    : 'bg-white/10 hover:bg-white/20 text-gray-200 border border-white/10'
                }`}
              >
                <span>{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Container for Active Tab Content */}
      <div className="glass-panel p-5 sm:p-8 rounded-3xl border border-gray-200/80 shadow-sm bg-white/90">
        
        {/* ========================================================= */}
        {/* TAB 1: HELP CENTRE */}
        {/* ========================================================= */}
        {currentTab === 'help_center' && (
          <div className="space-y-8 animate-fadeIn">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-gray-100">
              <div>
                <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                  Knowledge Base & Support
                </span>
                <h3 className="text-2xl font-bold text-gray-900 mt-2">AutoBid Help Centre</h3>
                <p className="text-sm text-gray-500 mt-1">Everything you need to know about buying, selling, and managing vehicle auctions.</p>
              </div>
              <div className="w-full sm:w-72">
                <div className="relative">
                  <input
                    type="text"
                    value={helpSearch}
                    onChange={(e) => setHelpSearch(e.target.value)}
                    placeholder="Search topics, questions, guides..."
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl pl-9 pr-3 py-2 text-xs text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                  />
                  <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </div>
              </div>
            </div>

            {/* Help Topics Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredHelpTopics.map((topic, idx) => (
                <div
                  key={idx}
                  className="bg-gray-50/70 hover:bg-white border border-gray-200/70 hover:border-red-200 rounded-2xl p-5 transition-all hover:shadow-md group flex flex-col justify-between"
                >
                  <div>
                    <div className="w-12 h-12 rounded-xl bg-white group-hover:bg-red-50 border border-gray-200/60 group-hover:border-red-200 flex items-center justify-center text-2xl shadow-xs transition mb-4">
                      {topic.icon}
                    </div>
                    <h4 className="text-base font-bold text-gray-900 group-hover:text-red-600 transition">
                      {topic.title}
                    </h4>
                    <p className="text-xs text-gray-600 mt-2 leading-relaxed">
                      {topic.description}
                    </p>
                  </div>
                  <div className="mt-4 pt-4 border-t border-gray-200/50 flex flex-wrap gap-1.5">
                    {topic.tags.map((tag, tIdx) => (
                      <span key={tIdx} className="text-[10px] font-medium bg-gray-100 text-gray-600 px-2 py-0.5 rounded-md">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Quick Action Strip */}
            <div className="bg-gradient-to-r from-red-50 to-orange-50 border border-red-200/70 rounded-2xl p-6 flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-red-600 text-white flex items-center justify-center font-bold text-lg shrink-0">
                  ⚡
                </div>
                <div>
                  <h4 className="text-sm font-bold text-gray-900">Need Immediate Human Assistance?</h4>
                  <p className="text-xs text-gray-600">Our customer satisfaction team is available 24/7 for live auctions and payment resolutions.</p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleTabClick('contact')}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl transition shadow-xs"
                >
                  Contact Support
                </button>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('support')}
                    className="px-4 py-2 bg-white hover:bg-gray-50 border border-gray-200 text-gray-800 text-xs font-bold rounded-xl transition shadow-xs"
                  >
                    Open Live Chat
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 2: FAQ'S */}
        {/* ========================================================= */}
        {currentTab === 'faq' && (
          <div className="space-y-6 animate-fadeIn">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-gray-100">
              <div>
                <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                  Got Questions?
                </span>
                <h3 className="text-2xl font-bold text-gray-900 mt-2">Frequently Asked Questions</h3>
                <p className="text-sm text-gray-500 mt-1">Quick answers to our most popular inquiries regarding auctions, bids, and accounts.</p>
              </div>

              {/* Search Bar */}
              <div className="w-full sm:w-72">
                <div className="relative">
                  <input
                    type="text"
                    value={faqSearch}
                    onChange={(e) => setFaqSearch(e.target.value)}
                    placeholder="Search FAQ keywords..."
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl pl-9 pr-3 py-2 text-xs text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                  />
                  <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </div>
              </div>
            </div>

            {/* Category Filter Pills */}
            <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
              {[
                { id: 'all', label: 'All FAQs' },
                { id: 'bidding', label: 'Bidding & Live Auctions' },
                { id: 'selling', label: 'Selling Vehicles' },
                { id: 'payments', label: 'Payments & Wallet' },
                { id: 'safety', label: 'Trust & Safety' },
              ].map(cat => (
                <button
                  key={cat.id}
                  onClick={() => setFaqCategory(cat.id as any)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                    faqCategory === cat.id
                      ? 'bg-gray-900 text-white shadow-xs'
                      : 'bg-gray-100 hover:bg-gray-200 text-gray-700'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Accordion Questions List */}
            <div className="space-y-3 pt-2">
              {filteredFaqs.length > 0 ? (
                filteredFaqs.map((faq) => {
                  const isOpen = expandedFaqId === faq.id;
                  return (
                    <div
                      key={faq.id}
                      className="border border-gray-200 rounded-2xl overflow-hidden transition-all bg-white"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedFaqId(isOpen ? null : faq.id)}
                        className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 hover:bg-gray-50/80 transition"
                      >
                        <span className="text-sm font-bold text-gray-900 flex items-center gap-2.5">
                          <span className="w-6 h-6 rounded-lg bg-red-50 text-red-600 flex items-center justify-center text-xs font-bold shrink-0">
                            Q
                          </span>
                          {faq.question}
                        </span>
                        <div className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform ${isOpen ? 'rotate-180 bg-red-50 text-red-600' : 'text-gray-400'}`}>
                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </div>
                      </button>
                      {isOpen && (
                        <div className="px-5 pb-5 pt-1 text-xs sm:text-sm text-gray-600 leading-relaxed border-t border-gray-100 bg-gray-50/40">
                          {faq.answer}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="text-center py-12 text-gray-500 text-sm">
                  No FAQs matching your search query. Try typing another term or contact our support team.
                </div>
              )}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 3: HELP & STEP-BY-STEP GUIDES */}
        {/* ========================================================= */}
        {currentTab === 'help' && (
          <div className="space-y-8 animate-fadeIn">
            <div className="pb-6 border-b border-gray-100">
              <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                Interactive Walkthrough
              </span>
              <h3 className="text-2xl font-bold text-gray-900 mt-2">How to Use AutoBid (Live Help)</h3>
              <p className="text-sm text-gray-500 mt-1">A step-by-step primer on participating in live vehicle bidding from start to finish.</p>
            </div>

            {/* 4-Step Process Visualizer */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  step: '01',
                  title: 'Verify Your ID',
                  desc: 'Submit your PAN card or National ID to unlock bidding permissions and seller authorizations.',
                  icon: '🪪',
                  btn: 'Verify Account',
                  action: onOpenVerification
                },
                {
                  step: '02',
                  title: 'Fund Your Wallet',
                  desc: 'Add deposits to your virtual wallet to guarantee bidding eligibility and security escrow.',
                  icon: '💳',
                  btn: 'Open Wallet',
                  action: () => onNavigate && onNavigate('wallet')
                },
                {
                  step: '03',
                  title: 'Enter Live Auction',
                  desc: 'Watch real-time bidding rooms, monitor vehicle specs, and place instant bids before clock expires.',
                  icon: '⚡',
                  btn: 'Join Live Room',
                  action: onJoinAuction
                },
                {
                  step: '04',
                  title: 'Win & Drive',
                  desc: 'Confirm vehicle delivery or hub pickup. Escrow funds are secured until inspection is verified.',
                  icon: '🏆',
                  btn: 'Browse Calendar',
                  action: onAuctionCalendar
                }
              ].map((s, idx) => (
                <div key={idx} className="bg-gradient-to-b from-gray-50 to-white border border-gray-200/80 rounded-2xl p-5 relative overflow-hidden flex flex-col justify-between shadow-xs">
                  <div className="text-3xl font-black text-gray-200 absolute right-3 top-3 select-none">
                    {s.step}
                  </div>
                  <div>
                    <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-100 text-red-600 flex items-center justify-center text-lg mb-3">
                      {s.icon}
                    </div>
                    <h4 className="text-sm font-bold text-gray-900">{s.title}</h4>
                    <p className="text-xs text-gray-600 mt-1.5 leading-relaxed">{s.desc}</p>
                  </div>
                  {s.btn && s.action && (
                    <button
                      type="button"
                      onClick={s.action}
                      className="mt-4 w-full py-2 bg-gray-900 hover:bg-black text-white text-[11px] font-bold rounded-lg transition"
                    >
                      {s.btn}
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Safety & Anti-Fraud Features */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-xl border border-blue-100 bg-blue-50/50">
                <div className="flex items-center gap-2 text-blue-700 font-bold text-xs uppercase mb-1">
                  <span>🛡️</span> 100% Verified Titles
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  Every listed vehicle requires valid RC registration verification and lien status checks before live bidding starts.
                </p>
              </div>
              <div className="p-4 rounded-xl border border-emerald-100 bg-emerald-50/50">
                <div className="flex items-center gap-2 text-emerald-700 font-bold text-xs uppercase mb-1">
                  <span>🔒</span> AutoBid Escrow Lock
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  Money never changes hands blindly. Funds remain safely locked in escrow until the winning buyer signs off.
                </p>
              </div>
              <div className="p-4 rounded-xl border border-amber-100 bg-amber-50/50">
                <div className="flex items-center gap-2 text-amber-700 font-bold text-xs uppercase mb-1">
                  <span>⏱️</span> Anti-Sniping Protection
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  Bids placed with under 30 seconds remaining automatically extend the clock by 30 seconds to maintain fairness.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 4: CONTACT US */}
        {/* ========================================================= */}
        {currentTab === 'contact' && (
          <div className="space-y-8 animate-fadeIn">
            <div className="pb-6 border-b border-gray-100">
              <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                Get in Touch
              </span>
              <h3 className="text-2xl font-bold text-gray-900 mt-2">Contact AutoBid Support</h3>
              <p className="text-sm text-gray-500 mt-1">Have an urgent auction inquiry, payment question, or need dispute help? We're here 24/7.</p>
            </div>

            <div className="space-y-6">
              {/* 1. CHAT WITH AUTOBID AGENT (1st) */}
              <div className="bg-gradient-to-r from-gray-900 via-slate-900 to-indigo-950 text-white p-5 sm:p-6 rounded-2xl border border-gray-800 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-white/15 text-white flex items-center justify-center text-xl shrink-0">
                    🤖
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-black uppercase tracking-wider bg-red-600 text-white px-2 py-0.5 rounded">
                        1. Instant AI Help
                      </span>
                      <h4 className="text-base font-bold text-white">Chat with AutoBid Agent</h4>
                    </div>
                    <p className="text-xs text-gray-300 mt-1 leading-relaxed max-w-xl">
                      Get immediate answers on live auctions, wallet deposits, KYC verification, or vehicle listings from our AutoBid AI Agent.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenAiAgent) {
                      onOpenAiAgent();
                    } else if (onNavigate) {
                      onNavigate('support');
                    }
                  }}
                  className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl transition shadow-xs cursor-pointer shrink-0 whitespace-nowrap"
                >
                  Chat with AutoBid Agent
                </button>
              </div>

              {/* 2. LIVE CHAT (2nd) */}
              <div id="contact-live-chat" className="bg-gray-50 p-5 sm:p-6 rounded-2xl border border-gray-200/80 space-y-3.5">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 flex items-center justify-center text-lg shrink-0 border border-emerald-200/80 dark:border-emerald-700/60">
                      💬
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-black uppercase tracking-wider bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-200 px-2 py-0.5 rounded border border-emerald-200/80 dark:border-emerald-700/60">
                          2. Support Desk
                        </span>
                        <h4 className="text-base font-bold text-gray-900 dark:text-slate-100">Live Chat</h4>
                      </div>
                      <p className="text-xs text-gray-600 dark:text-slate-300 mt-0.5">Send a live message and wait for a human specialist&apos;s response.</p>
                    </div>
                  </div>
                  {inlineChat && (
                    <span className="text-[11px] font-mono font-bold bg-white border border-gray-200 px-2.5 py-1 rounded-lg text-gray-800">
                      Ticket ID: {formatTicketDisplayId(inlineChat)}
                    </span>
                  )}
                </div>

                {!inlineChatOpen ? (
                  <button
                    type="button"
                    onClick={handleStartInlineChat}
                    className="w-full sm:w-auto px-5 py-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl transition cursor-pointer"
                  >
                    Start / Open Live Chat
                  </button>
                ) : !currentUser ? (
                  <div className="p-4 bg-white border border-gray-200 rounded-xl text-xs text-gray-700 space-y-2.5">
                    <p>Please sign in to send live messages and receive a unique Ticket ID.</p>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('auth')}
                        className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg text-xs cursor-pointer"
                      >
                        Sign In / Register
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="bg-white border border-gray-200 rounded-xl overflow-hidden flex flex-col h-72">
                    <div className="px-3.5 py-2 bg-gray-100 border-b border-gray-200 flex items-center justify-between text-[11px]">
                      <span className="font-bold text-gray-800">
                        {inlineChat ? `Ticket #${formatTicketDisplayId(inlineChat)}` : 'Connecting...'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setInlineChatOpen(false)}
                        className="text-gray-500 hover:text-gray-900 font-semibold cursor-pointer"
                      >
                        Minimize
                      </button>
                    </div>
                    {inlineChatError && (
                      <div className="px-3 py-1.5 bg-red-50 text-red-700 text-[11px] border-b border-red-200">
                        {inlineChatError}
                      </div>
                    )}
                    <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-gray-50">
                      {inlineChatMessages.length === 0 ? (
                        <p className="text-[11px] text-gray-500 text-center py-6">
                          Send your message below and wait for our support team&apos;s response.
                        </p>
                      ) : (
                        inlineChatMessages.map((m) => (
                          <div
                            key={m.id}
                            className={`flex ${m.senderId === currentUser.id ? 'justify-end' : 'justify-start'}`}
                          >
                            <div
                              className={`max-w-[85%] px-3 py-1.5 rounded-lg text-xs ${
                                m.senderId === currentUser.id
                                  ? 'bg-red-600 text-white'
                                  : 'bg-white border border-gray-200 text-gray-900'
                              }`}
                            >
                              <p>{m.text}</p>
                            </div>
                          </div>
                        ))
                      )}
                      <div ref={inlineMessagesEndRef} />
                    </div>
                    <form onSubmit={handleSendInlineMessage} className="p-2 border-t border-gray-200 flex gap-1.5 bg-white">
                      <input
                        type="text"
                        value={inlineMsgInput}
                        onChange={(e) => setInlineMsgInput(e.target.value)}
                        placeholder="Type live message..."
                        className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                      <button
                        type="submit"
                        disabled={!inlineChat}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-bold text-xs rounded-lg cursor-pointer"
                      >
                        Send
                      </button>
                    </form>
                  </div>
                )}
              </div>

              {/* 3. PRIORITY HOTLINE CALL (3rd) */}
              <div className="bg-gray-50 p-5 sm:p-6 rounded-2xl border border-gray-200/80 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-red-100 dark:bg-red-950/70 text-red-600 dark:text-red-300 flex items-center justify-center text-lg shrink-0 border border-red-200/80 dark:border-red-700/60">
                    📞
                  </div>
                  <div className="flex-1 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-black uppercase tracking-wider bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-200 px-2 py-0.5 rounded border border-red-200/80 dark:border-red-700/60">
                        3. Phone Support
                      </span>
                      <h4 className="text-base font-bold text-gray-900 dark:text-slate-100">Priority Hotline Call</h4>
                    </div>
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-700/60 rounded-lg px-3 py-1.5 inline-block">
                      Incoming call from your region isn&apos;t available.
                    </p>
                    <p className="text-xs text-gray-600 dark:text-slate-300 leading-relaxed">
                      Submit issue with phone number to receive a phone call from authorities.{' '}
                      <span className="font-semibold text-gray-800 dark:text-slate-100">Working Hours: 7:00 AM – 11:00 PM (7 days a week)</span>
                    </p>
                  </div>
                </div>

                {ongoingCallRequest && (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-[11px] text-emerald-900">
                    Ongoing call request{' '}
                    <strong className="font-mono">{formatTicketDisplayId(ongoingCallRequest)}</strong>
                    {ongoingCallRequest.scheduledDate && ongoingCallRequest.scheduledTimeSlot
                      ? ` (${ongoingCallRequest.scheduledDate}, ${ongoingCallRequest.scheduledTimeSlot})`
                      : ''}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setCallSuccessTicket(null);
                    setCallError(null);
                    setShowCallModal(true);
                  }}
                  className="w-full sm:w-auto py-2.5 px-5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl transition shadow-xs cursor-pointer"
                >
                  Submit Request for Call
                </button>
              </div>

              {/* 4. EMAIL INQUIRIES (4th) */}
              <div className="bg-gray-50 p-5 sm:p-6 rounded-2xl border border-gray-200/80 space-y-3.5">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-300 flex items-center justify-center text-lg shrink-0 border border-blue-200/80 dark:border-blue-700/60">
                    ✉️
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-black uppercase tracking-wider bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-200 px-2 py-0.5 rounded border border-blue-200/80 dark:border-blue-700/60">
                        4. Direct Email
                      </span>
                      <h4 className="text-base font-bold text-gray-900 dark:text-slate-100">Email Inquiries</h4>
                    </div>
                    <p className="text-xs text-gray-600 dark:text-slate-300 mt-0.5">Select a support desk address:</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(['support@auksion.store', 'information@auksion.store'] as const).map((addr) => {
                    const isSelected = selectedSupportEmail === addr;
                    return (
                      <button
                        key={addr}
                        type="button"
                        onClick={() => setSelectedSupportEmail(addr)}
                        className={`w-full text-left px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition flex items-center justify-between cursor-pointer ${
                          isSelected
                            ? 'bg-white dark:bg-slate-800 border-blue-500 text-blue-900 dark:text-blue-200 shadow-xs'
                            : 'bg-white/60 dark:bg-slate-900/60 border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800'
                        }`}
                      >
                        <span>{addr}</span>
                        <span className={`w-2.5 h-2.5 rounded-full ${isSelected ? 'bg-blue-600 dark:bg-blue-400' : 'bg-gray-300 dark:bg-slate-600'}`} />
                      </button>
                    );
                  })}
                </div>

                <div className="p-3 bg-white rounded-xl border border-gray-200 space-y-1.5 text-xs">
                  <p className="text-gray-700">
                    Average response time : <span className="font-semibold text-gray-900">under 2 hours</span>
                  </p>
                  <p className="font-bold text-gray-900 leading-snug">
                    In support, select the email from which your account has been created
                    {currentUser?.email ? `: ${currentUser.email}` : '.'}
                  </p>
                </div>

                {selectedSupportEmail && (
                  <a
                    href={`mailto:${selectedSupportEmail}?subject=${encodeURIComponent(
                      `Support Inquiry (${currentUser?.email || 'Account Support'})`
                    )}&body=${encodeURIComponent(
                      `From: support@auksion.store\nTo: ${selectedSupportEmail}\nAccount Email: ${
                        currentUser?.email || 'Enter your registered account email'
                      }\n\nPlease describe your issue below:\n`
                    )}`}
                    className="w-full sm:w-auto py-2.5 px-5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition shadow-xs inline-flex items-center justify-center gap-2"
                  >
                    <span>Contact Through Email ({selectedSupportEmail})</span>
                  </a>
                )}
              </div>

              {/* 5. SEND US AN INQUIRY (5th) */}
              <div className="bg-white border border-gray-200/80 rounded-2xl p-5 sm:p-6 shadow-xs">
                {submitSuccess ? (
                  <div className="text-center py-8 space-y-4">
                    <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-2xl mx-auto">
                      ✓
                    </div>
                    <h4 className="text-xl font-bold text-gray-900">Message Received!</h4>
                    <p className="text-xs sm:text-sm text-gray-600 max-w-md mx-auto">
                      Thank you for contacting AutoBid Support. Your inquiry ticket reference number is{' '}
                      <span className="font-bold font-mono text-red-600">{submitSuccess}</span>. An auction specialist will respond shortly.
                    </p>
                    <button
                      type="button"
                      onClick={() => setSubmitSuccess(null)}
                      className="px-5 py-2 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl transition cursor-pointer"
                    >
                      Send Another Inquiry
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleContactSubmit} className="space-y-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-black uppercase tracking-wider bg-gray-100 text-gray-700 px-2 py-0.5 rounded">
                        5. Inquiry Form
                      </span>
                      <h4 className="text-base font-bold text-gray-900">Send Us an Inquiry</h4>
                    </div>

                    {submitError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-semibold">
                        {submitError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Your Full Name *</label>
                        <input
                          type="text"
                          required
                          value={contactName}
                          onChange={(e) => setContactName(e.target.value)}
                          placeholder="e.g. John Doe"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Email Address *</label>
                        <input
                          type="email"
                          required
                          value={contactEmail}
                          onChange={(e) => setContactEmail(e.target.value)}
                          placeholder="e.g. john@example.com"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Phone / WhatsApp (Optional)</label>
                        <input
                          type="text"
                          value={contactPhone}
                          onChange={(e) => setContactPhone(e.target.value)}
                          placeholder="+91 98765 43210"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Department / Subject *</label>
                        <select
                          value={contactSubject}
                          onChange={(e) => setContactSubject(e.target.value)}
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        >
                          <option value="Live Bidding Assistance">Live Bidding Assistance</option>
                          <option value="Payment, Deposits & Escrow">Payment, Deposits & Escrow</option>
                          <option value="Vehicle Verification & Title">Vehicle Verification & Title</option>
                          <option value="Dispute & Inconvenience Claim">Dispute & Inconvenience Claim</option>
                          <option value="Seller Listing Support">Seller Listing Support</option>
                          <option value="General Question">General Question</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">Detailed Message *</label>
                      <textarea
                        required
                        rows={4}
                        value={contactMessage}
                        onChange={(e) => setContactMessage(e.target.value)}
                        placeholder="Please describe your vehicle question, auction ID, or support request..."
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition resize-none"
                      />
                    </div>

                    <div className="pt-2 flex items-center justify-between flex-wrap gap-3">
                      <span className="text-[11px] text-gray-400">
                        Protected by AutoBid Secure Communications.
                      </span>
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="px-6 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition shadow-md shadow-red-600/30 flex items-center gap-2 cursor-pointer"
                      >
                        {isSubmitting ? (
                          <>
                            <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                            <span>Sending...</span>
                          </>
                        ) : (
                          <>
                            <span>Send Inquiry</span>
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                            </svg>
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* 6. RAISE TICKET (6th) */}
              <div id="contact-raise-ticket" className="bg-white border border-gray-200/80 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 px-2 py-0.5 rounded">
                    6. Support Ticket
                  </span>
                  <h4 className="text-base font-bold text-gray-900">Raise Ticket</h4>
                </div>

                {!currentUser || auth.currentUser?.uid !== currentUser.id ? (
                  <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-xs text-gray-600 font-medium">
                      Sign in to raise a formal support ticket linked to your AutoBid account.
                    </p>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('auth')}
                        className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl cursor-pointer shrink-0"
                      >
                        Sign In / Register
                      </button>
                    )}
                  </div>
                ) : raiseTicketSuccess ? (
                  <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-xl text-center space-y-3">
                    <p className="text-sm font-bold text-emerald-900">
                      Support Ticket Raised Successfully!
                    </p>
                    <p className="text-xs text-emerald-800">
                      Your unique Ticket ID is{' '}
                      <strong className="font-mono text-sm text-red-700">{raiseTicketSuccess}</strong>. You can track it below in View Tickets &amp; Requests.
                    </p>
                    <button
                      type="button"
                      onClick={() => setRaiseTicketSuccess(null)}
                      className="px-4 py-2 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl cursor-pointer"
                    >
                      Raise Another Ticket
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleRaiseTicketSubmit} className="space-y-4">
                    {raiseTicketError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
                        {raiseTicketError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Ticket Category *</label>
                        <select
                          value={raiseCategory}
                          onChange={(e) => setRaiseCategory(e.target.value)}
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        >
                          <option value="amount_related">Payments, Deposits &amp; Refunds</option>
                          <option value="account_related">Account Related Issue</option>
                          <option value="verification_related">Account Verification Issue</option>
                          <option value="bidding_related">Seller / Buyer Listing &amp; Bidding</option>
                          <option value="other">Other</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">Subject *</label>
                        <input
                          type="text"
                          required
                          value={raiseSubject}
                          onChange={(e) => setRaiseSubject(e.target.value)}
                          placeholder="Brief summary of your issue"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-gray-700 mb-1">Ticket Description *</label>
                      <textarea
                        required
                        rows={3}
                        value={raiseDesc}
                        onChange={(e) => setRaiseDesc(e.target.value)}
                        placeholder="Provide full details for our support team..."
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white transition resize-none"
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={isSubmittingRaiseTicket}
                        className="px-6 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition cursor-pointer"
                      >
                        {isSubmittingRaiseTicket ? 'Submitting Ticket...' : 'Submit Ticket'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* 7. VIEW TICKETS AND REQUESTS (7th - button to open View Tickets page) */}
              <div id="contact-view-tickets" className="bg-gray-50 p-5 sm:p-6 rounded-2xl border border-gray-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] font-black uppercase tracking-wider bg-indigo-100 dark:bg-indigo-950/70 text-indigo-800 dark:text-indigo-200 px-2 py-0.5 rounded border border-indigo-200/80 dark:border-indigo-700/60">
                      7. Ticket History
                    </span>
                    <h4 className="text-base font-bold text-gray-900 dark:text-slate-100">View Tickets and Requests</h4>
                  </div>
                  <p className="text-xs text-gray-600 dark:text-slate-300 leading-relaxed">
                    Open the View Tickets page to inspect your Live Chat conversations, Raised Tickets, Priority Call Tickets, and Inquiry Tickets.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenViewTickets) {
                      onOpenViewTickets();
                    } else if (onNavigate) {
                      onNavigate('view_tickets');
                    }
                  }}
                  className="px-5 py-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl transition shadow-xs cursor-pointer shrink-0 whitespace-nowrap"
                >
                  View Tickets
                </button>
              </div>
            </div>

            {/* Priority Callback Mini-Page Modal */}
            {showCallModal && (
              <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
                <div className="bg-white rounded-3xl border border-gray-200 shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
                  <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-4">
                    <div>
                      <span className="text-[11px] font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-0.5 rounded-md">
                        Priority Hotline Callback
                      </span>
                      <h4 className="text-lg font-bold text-gray-900 mt-1.5">
                        Submit Request for Call
                      </h4>
                      <p className="text-xs text-gray-600 mt-0.5">
                        Working hours for outgoing calls: <strong>7:00 AM to 11:00 PM</strong>, 7 days a week.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCallModal(false)}
                      className="px-2.5 py-1 text-xs font-bold text-gray-500 hover:text-gray-900 bg-gray-100 rounded-lg cursor-pointer"
                    >
                      Close
                    </button>
                  </div>

                  {ongoingCallRequest && !callSuccessTicket && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 leading-relaxed">
                      <strong>Ongoing call request detected (#{formatTicketDisplayId(ongoingCallRequest)}):</strong>{' '}
                      The present 4 hours are reserved. Please choose an available slot starting 4 hours from now or on the next day.
                    </div>
                  )}

                  {callSuccessTicket ? (
                    <div className="text-center py-6 space-y-4">
                      <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-2xl mx-auto">
                        ✓
                      </div>
                      <h5 className="text-lg font-bold text-gray-900">Callback Request Scheduled!</h5>
                      <p className="text-xs text-gray-600 leading-relaxed max-w-sm mx-auto">
                        Your Priority Call Ticket ID is{' '}
                        <strong className="font-mono text-red-600 text-sm">{callSuccessTicket.ticketNumber}</strong>.
                        Authorities will call <strong className="font-mono">{callSuccessTicket.phoneNumber}</strong> on{' '}
                        <strong>{callSuccessTicket.scheduledDate}</strong> between{' '}
                        <strong>{callSuccessTicket.scheduledTimeSlot}</strong>.
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowCallModal(false)}
                        className="px-6 py-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleCallRequestSubmit} className="space-y-4">
                      {callError && (
                        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
                          {callError}
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">1. Your Name *</label>
                        <input
                          type="text"
                          required
                          value={callName}
                          onChange={(e) => setCallName(e.target.value)}
                          placeholder="Enter your full name"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">
                          2. Phone Number to Receive a Call On *
                        </label>
                        <input
                          type="tel"
                          required
                          value={callPhone}
                          onChange={(e) => setCallPhone(e.target.value)}
                          placeholder="e.g. +91 98765 43210"
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">
                          3. Subject (Optional)
                        </label>
                        <select
                          value={callSubject}
                          onChange={(e) => setCallSubject(e.target.value)}
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
                        >
                          <option value="">-- Select subject (optional) --</option>
                          {PRIORITY_CALL_SUBJECTS.map((subj) => (
                            <option key={subj} value={subj}>
                              {subj}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-700 mb-1">
                          4. Content / Issue Details *
                        </label>
                        <textarea
                          required
                          rows={3}
                          value={callContent}
                          onChange={(e) => setCallContent(e.target.value)}
                          placeholder="Describe your issue so our team prepares before calling..."
                          className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white resize-none"
                        />
                      </div>

                      <div className="p-3.5 bg-gray-50 border border-gray-200 rounded-2xl space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <label className="text-xs font-bold text-gray-800">5. Select Date &amp; Time *</label>
                          <span className="text-[10px] font-semibold text-gray-600">
                            7AM – 11PM (7 days) &bull; +4 hrs today
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-gray-600 mb-1">Date</label>
                            <input
                              type="date"
                              required
                              min={toLocalDateInputString()}
                              value={callDate}
                              onChange={(e) => setCallDate(e.target.value)}
                              className="w-full bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                            />
                            <div className="flex gap-1.5 mt-1.5">
                              <button
                                type="button"
                                onClick={() => setCallDate(toLocalDateInputString())}
                                className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                                  callDate === toLocalDateInputString()
                                    ? 'bg-gray-900 text-white border-gray-900'
                                    : 'bg-white text-gray-700 border-gray-200'
                                }`}
                              >
                                Today
                              </button>
                              <button
                                type="button"
                                onClick={() => setCallDate(getTomorrowLocalDateString())}
                                className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                                  callDate === getTomorrowLocalDateString()
                                    ? 'bg-gray-900 text-white border-gray-900'
                                    : 'bg-white text-gray-700 border-gray-200'
                                }`}
                              >
                                Tomorrow
                              </button>
                            </div>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                              Available Time Slot
                            </label>
                            {availableCallSlots.length > 0 ? (
                              <select
                                required
                                value={callTimeSlot}
                                onChange={(e) => setCallTimeSlot(e.target.value)}
                                className="w-full bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500"
                              >
                                {availableCallSlots.map((slot) => (
                                  <option key={slot.value} value={slot.value}>
                                    {slot.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <div className="p-2 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900 space-y-1.5">
                                <p>
                                  No slots remain today (next 4-hour window exceeds 11PM). Choose tomorrow or a later date.
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setCallDate(getTomorrowLocalDateString())}
                                  className="px-2 py-1 bg-amber-600 text-white font-bold rounded text-[10px] cursor-pointer"
                                >
                                  Select Tomorrow
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmittingCall || availableCallSlots.length === 0}
                        className="w-full py-3 bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white text-xs font-bold rounded-xl transition shadow-md cursor-pointer"
                      >
                        {isSubmittingCall ? 'Submitting Request...' : 'Submit Callback Request'}
                      </button>
                    </form>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 5: TERMS & CONDITIONS */}
        {/* ========================================================= */}
        {currentTab === 'terms' && (
          <div className="space-y-6 animate-fadeIn text-gray-700">
            <div className="pb-6 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                  Legal Agreement
                </span>
                <h3 className="text-2xl font-bold text-gray-900 mt-2">Terms & Conditions of Use</h3>
                <p className="text-xs text-gray-400 mt-1">Effective Date: October 2026 | Version 4.2</p>
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg self-start transition flex items-center gap-1.5"
              >
                <span>🖨️</span> Print Terms
              </button>
            </div>

            <div className="prose prose-sm max-w-none text-xs sm:text-sm space-y-5 leading-relaxed">
              <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 font-medium text-gray-800">
                <strong>Notice to All Users:</strong> By accessing, browsing, bidding, or listing vehicles on AutoBid ("the Platform"), you acknowledge that you have read, understood, and unconditionally agree to be bound by these Terms & Conditions.
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">1. Eligibility & Account Verification</h4>
                <p>
                  You must be at least 18 years of age and hold legal capacity to enter binding contracts. To place bids exceeding standard demo thresholds or to list vehicles for sale, users must submit government-issued identification (such as PAN Card or National ID) and undergo identity verification. AutoBid reserves the right to suspend or reject any account that submits false or misleading documentation.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">2. Live Auction Rules & Binding Bids</h4>
                <p>
                  Every bid placed during an active live auction or pre-bid calendar is a legally enforceable irrevocable offer to purchase the vehicle at the specified amount. Once submitted, a bid cannot be cancelled, modified, or revoked. The user with the highest bid equal to or exceeding the seller's reserve price at the termination of the live auction clock is declared the winning buyer.
                </p>
                <p className="mt-2">
                  <strong>Clock Anti-Sniping Policy:</strong> In order to maintain fair bidding conditions, any valid bid submitted within the final thirty (30) seconds of an auction clock will automatically trigger an extension of thirty (30) additional seconds until all competitive bidding has ceased.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">3. Fees, Buyer's Premium & Escrow Security</h4>
                <p>
                  AutoBid charges a nominal platform convenience commission of 0.1% on the final hammer price, deducted automatically from the settlement. Winning bidders must complete final escrow settlement within forty-eight (48) hours of auction closure. All deposits and purchase sums remain held in secured escrow until initial physical vehicle handover or title delivery is validated.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">4. Seller Representations & Vehicle Warranties</h4>
                <p>
                  Sellers warrant and represent that they are the legal owners or authorized representatives of the vehicle listed, that the vehicle has a clear, marketable, and unencumbered title (unless explicitly disclosed as salvage/lien in the listing), and that the uploaded odometer readings, photos, RC card details, and condition reports are accurate and complete.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">5. "As-Is, Where-Is" Disclosures & Inconvenience Policy</h4>
                <p>
                  Except where explicit written mechanical guarantees are provided, vehicles are sold on an "As-Is, Where-Is" basis. However, in the event that a vehicle possesses an undisclosed major frame crack, flooded engine block, or fraudulent mileage mismatch, the buyer may trigger the AutoBid Inconvenience Protection Policy within forty-eight (48) hours of receipt for independent inspection review and full escrow refund.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">6. Default, Penalties & Blacklisting</h4>
                <p>
                  Failure to remit winning purchase amounts within the required time frame constitutes an actionable breach of contract. In such events, the bidder's security deposit shall be forfeited, their account permanently blacklisted across all associated phone numbers and emails, and the vehicle may be re-auctioned or offered to the secondary bidder.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">7. Governing Law & Dispute Jurisdiction</h4>
                <p>
                  These Terms shall be governed by and construed in accordance with the applicable laws of the jurisdiction of AutoBid's incorporated corporate office. Any legal disputes or claims shall be resolved exclusively through binding arbitration.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">8. KYC Identity Verification & Compliance</h4>
                <p>
                  To comply with anti-money laundering (AML) and marketplace fraud prevention regulations, AutoBid requires identity verification (PAN, National ID, and OTP-verified phone number) prior to participating in live auctions or publishing vehicle listings. Submitting forged or third-party identity documents results in permanent account suspension and asset freeze.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">9. Pre-Bids, Buy Now Purchases & Vehicle Handover</h4>
                <p>
                  Upcoming auctions may accept pre-bids which establish the opening bid when the live auction commences. Vehicles listed under Direct Sale ("Buy Now") allow immediate purchase at the seller's listed asking price subject to platform confirmation. Physical vehicle inspection, RC transfer, and delivery logistics remain the shared responsibility of the buyer and seller unless an AutoBid managed concierge service is explicitly contracted.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">10. Virtual Wallet, CT Account Deposits & CT Collection</h4>
                <p>
                  Customer deposits processed into the CT Account treasury ledger are credited in INR virtual credits upon verification. All virtual funds spent across the platform for bidding utilities, boosters, stock insights, donations, and auction commissions are collected into CT Collection. Wallet balances operate on a deposit-only virtual credit model for exclusive use on the AutoBid platform.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">11. Platform Utility Services, Boosters & Stock Insights</h4>
                <p>
                  Fees paid from your virtual wallet for vehicle visibility boosters, promotional placements, inspections, or unlocking Stock Insights are non-refundable once the utility or promotion has been activated on the platform.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">12. Prohibited Conduct, Shill Bidding & Security</h4>
                <p>
                  Users strictly must not engage in shill bidding, bid manipulation, multi-account collusion, automated scraping, bypassing payment controls, or sharing abusive/fraudulent content. Active sessions may be monitored for shared IP anomalies and terminated immediately if policy violations or unauthorized access are detected.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">13. Disclaimer of Warranties & Limitation of Liability</h4>
                <p>
                  While AutoBid provides AI diagnostics, specification checks, and escrow tooling, all vehicles are auctioned and sold on an "as-is, where-is" basis unless backed by a separate written inspection guarantee. To the fullest extent permitted by law, AutoBid's aggregate liability for any claim arising out of platform use shall not exceed the platform service fees paid by the claimant during the preceding three (3) months.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">14. Account Termination, Appeals & Amendments</h4>
                <p>
                  Users may request voluntary account deletion through the Settings & Support portal, subject to settlement of active bids and pending financial transactions. Suspended users may submit an appeal for administrative review. AutoBid may update these Terms from time to time; continued use of the platform following notice constitutes acceptance of the revised Terms.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 6: PRIVACY POLICY */}
        {/* ========================================================= */}
        {currentTab === 'privacy' && (
          <div className="space-y-6 animate-fadeIn text-gray-700">
            <div className="pb-6 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-xs font-black uppercase tracking-wider text-red-600 bg-red-50 px-2.5 py-1 rounded-md">
                  Data Protection
                </span>
                <h3 className="text-2xl font-bold text-gray-900 mt-2">Privacy & Data Governance Policy</h3>
                <p className="text-xs text-gray-400 mt-1">Last Revised: October 2026 | GDPR & CCPA Compliant</p>
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg self-start transition flex items-center gap-1.5"
              >
                <span>🖨️</span> Print Policy
              </button>
            </div>

            <div className="prose prose-sm max-w-none text-xs sm:text-sm space-y-5 leading-relaxed">
              <div className="p-4 rounded-xl bg-blue-50/60 border border-blue-200 text-blue-900 font-medium">
                <strong>Our Commitment:</strong> At AutoBid, protecting your privacy and confidential transactional records is central to our mission. We never sell, lease, or monetize your personal identity to marketing brokers.
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">1. Information We Collect</h4>
                <ul className="list-disc pl-5 space-y-1.5 text-gray-600">
                  <li><strong>Account Profile:</strong> Full name, verified email address, phone number, profile photo, and chosen username.</li>
                  <li><strong>Identity Documents (KYC):</strong> Government ID, PAN card, national identity card numbers, and uploaded verification document images.</li>
                  <li><strong>Vehicle & Transactional Data:</strong> VIN numbers, vehicle registration cards (RC), bid histories, platform service transactions, and CT Account deposit records.</li>
                  <li><strong>Technical & Device Data:</strong> IP address, device fingerprints, browser session cookies, and login timestamps to prevent duplicate bidding collusion.</li>
                </ul>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">2. How We Utilize Your Information</h4>
                <p>
                  Your information is utilized solely to provide, operate, and safeguard the vehicle auction ecosystem, including:
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-gray-600 mt-2">
                  <li>Authenticating user access and validating identity compliance for real-time live bidding.</li>
                  <li>Executing legal vehicle title assignments, bills of sale, and transfer receipts.</li>
                  <li>Protecting escrow payments and investigating suspicious bidding activity.</li>
                  <li>Transmitting transactional alerts, outbid notifications, and support messages.</li>
                </ul>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">3. Storage & Cryptographic Security</h4>
                <p>
                  All personal records, passwords, and KYC documents are encrypted both in-transit using TLS 1.3 encryption and at-rest using AES-256 standard cryptographic suites. Access to sensitive documentation is restricted strictly to authorized platform compliance personnel on a need-to-know basis.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">4. Disclosure to Third Parties</h4>
                <p>
                  We share transactional details only under the following limited conditions:
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-gray-600 mt-2">
                  <li>Between the winning buyer and verified seller to execute the vehicle handover and RC paperwork.</li>
                  <li>With certified logistics carriers (if transportation was requested by the buyer).</li>
                  <li>To law enforcement or judicial bodies if required by statutory warrant or legal process.</li>
                </ul>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">5. User Privacy Rights & Deletion</h4>
                <p>
                  You retain the right to inspect, correct, or request the closure and permanent deletion of your account and personal records, subject to regulatory vehicle title retention obligations under applicable transportation laws. To exercise your rights, contact our Data Protection Officer at <span className="font-semibold text-gray-900">privacy@autobid.com</span>.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 7: COOKIE POLICY & AUTO-RECOVERY */}
        {/* ========================================================= */}
        {currentTab === 'cookies' && (
          <div className="space-y-6 animate-fadeIn">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-gray-100">
              <div>
                <span className="text-xs font-black uppercase tracking-wider text-amber-600 bg-amber-50 px-2.5 py-1 rounded-md">
                  Cookies & Session Continuity
                </span>
                <h3 className="text-2xl font-bold text-gray-900 mt-2">Cookie Policy & Auto-Recovery Standard</h3>
                <p className="text-sm text-gray-500 mt-1">Official disclosure regarding HTTP cookies, draft preservation, and state resumption technology.</p>
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg self-start transition flex items-center gap-1.5 cursor-pointer"
              >
                <span>🖨️</span> Print Policy
              </button>
            </div>

            <div className="prose prose-sm max-w-none text-xs sm:text-sm space-y-5 leading-relaxed text-gray-700">
              <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 text-amber-900 font-medium">
                <strong>Our Continuity Guarantee:</strong> AutoBid implements an intelligent cookie and browser storage persistence engine. If you accidentally leave, close your browser, or lose connectivity in the middle of any process (such as listing a car at Step 3 or 4, uploading KYC verification documents, or funding your wallet), all your entered details, pricing, and uploaded photos are preserved securely so you can resume exactly where you left off.
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">1. What Are Cookies?</h4>
                <p>
                  Cookies are compact data files placed on your browser or device by websites you visit. They are widely utilized across modern web infrastructure to ensure web applications function reliably, remember user authentication, and deliver seamless multi-step workflows. AutoBid pairs lightweight HTTP cookies with high-capacity local storage mirrors to handle rich multi-image vehicle uploads without data corruption.
                </p>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">2. Categories of Cookies We Deploy</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
                  <div className="p-4 rounded-xl border border-gray-200 bg-gray-50/50">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                      <h5 className="font-bold text-sm text-gray-900">Strictly Necessary (Always Active)</h5>
                    </div>
                    <p className="text-xs text-gray-600">
                      Essential for authentication, secure token exchange, bid security, and CSRF protection. Cannot be disabled without breaking core platform accessibility.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/30">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-amber-500"></span>
                      <h5 className="font-bold text-sm text-gray-900">Workflow Drafts & Auto-Recovery</h5>
                    </div>
                    <p className="text-xs text-gray-600">
                      Saves your progress across car listing steps (1 through 6), KYC phone & document uploads, and wallet transaction drafts. Automatically restores state on return.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/30">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-blue-500"></span>
                      <h5 className="font-bold text-sm text-gray-900">Functional & User Preferences</h5>
                    </div>
                    <p className="text-xs text-gray-600">
                      Remembers your preferred platform language, vehicle filter views, audio bid effects, and discovery drawer preferences.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl border border-purple-200 bg-purple-50/30">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-purple-500"></span>
                      <h5 className="font-bold text-sm text-gray-900">Diagnostics & Speed Optimization</h5>
                    </div>
                    <p className="text-xs text-gray-600">
                      Measures WebSocket synchronization latency, image compression rendering times, and server response speeds to maintain sub-second bidding latency.
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">3. Auto-Save & Recovery Workflows in Action</h4>
                <ul className="list-disc pl-5 space-y-2 text-gray-600">
                  <li>
                    <strong>Sell Vehicle Flow (Steps 1–6):</strong> Saves chosen auction method, uploaded car images, cover selection, VIN, vehicle specs, inspection condition, registration card, and scheduled auction dates. Reopening the site or refreshing will restore you straight to your current step.
                  </li>
                  <li>
                    <strong>Identity Verification (KYC):</strong> If you finish Step 1 (phone OTP) or are in the middle of uploading your PAN / National ID photos and leave the tab, your entered information is retained.
                  </li>
                  <li>
                    <strong>Wallet Deposits & Payments:</strong> Retains entered deposit amounts, selected payment methods, and platform payment notes until the transaction is successfully confirmed.
                  </li>
                </ul>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">4. When Is a Draft Cleared?</h4>
                <p>
                  Your in-progress draft is kept safe until either:
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 text-gray-600 mt-2">
                  <li>You complete and publish the workflow (e.g. your vehicle is listed or your verification request is sent).</li>
                  <li>You explicitly click <strong>"Discard Draft & Start Fresh"</strong> or <strong>"Reset Form"</strong> in the exit dialog.</li>
                  <li>The draft retention period expires (default 30 days configurable by platform administrators).</li>
                </ol>
              </div>

              <div>
                <h4 className="text-base font-bold text-gray-900 mb-2">5. Managing & Clearing Your Cookies</h4>
                <p>
                  You can inspect and update your cookie preferences at any time using the floating Cookie Preference banner or the Settings menu. Furthermore, platform administrators have access to the dedicated <strong>Cookie Governance CMS</strong> to audit cookie lifespans and ensure strict compliance with global privacy standards.
                </p>
              </div>
            </div>
          </div>
        )}

      </div>
    </section>
  );
};
