import React, { useState, useEffect, useRef } from 'react';
import {
  MessageCircle,
  Mail,
  Ticket,
  ShieldCheck,
  Send,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  X,
  Upload,
} from 'lucide-react';
import { User, SupportChat, ChatMessage } from '../types';
import { UserTicketsView } from './UserTicketsView';
import { generateRandomTicketId, formatTicketDisplayId } from '../utils/ticketHelpers';
import {
  auth,
  db,
  collection,
  addDoc,
  getDocs,
  query,
  where,
  onSnapshot,
  orderBy,
  updateDoc,
  doc,
  OperationType,
  buildFirestoreErrorInfo,
} from '../firebase';

interface HelpSupportProps {
  currentUser: User | null;
  onNavigate: (view: string) => void;
}

export const HelpSupport: React.FC<HelpSupportProps> = ({ currentUser, onNavigate }) => {
  const [activeTab, setActiveTab] = useState<'help' | 'tickets' | 'verify'>('help');
  const [chatMode, setChatMode] = useState(false);
  const [ticketMode, setTicketMode] = useState(false);
  const [selectedEmailRecipient, setSelectedEmailRecipient] = useState<'support@auksion.store' | 'information@auksion.store'>('support@auksion.store');

  // Notice State (replaces window.alert)
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Verification State
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(currentUser?.email || '');
  const [docName, setDocName] = useState('');
  const [isSubmittingVerify, setIsSubmittingVerify] = useState(false);

  // Chat State
  const [chat, setChat] = useState<SupportChat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [msgInput, setMsgInput] = useState('');
  const [isStartingChat, setIsStartingChat] = useState(false);

  // Ticket State
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketDesc, setTicketDesc] = useState('');
  const [isSubmittingTicket, setIsSubmittingTicket] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEmail(currentUser?.email || '');
    setChat(null);
    setMessages([]);
  }, [currentUser?.id, currentUser?.email]);

  useEffect(() => {
    if (!chatMode || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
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
          setChat(c);

          if (c.unreadCountUser && c.unreadCountUser > 0) {
            updateDoc(doc(db, 'support_chats', c.id), { unreadCountUser: 0 }).catch(() => {});
          }
        } else {
          setChat(null);
          setMessages([]);
        }
      },
      (err) => {
        const info = buildFirestoreErrorInfo(err, OperationType.LIST, 'support_chats');
        console.error('Chat fetch error:', info);
        setNotice({ type: 'error', text: 'Unable to load support chat right now. Please try again.' });
      }
    );
    return () => unsub();
  }, [chatMode, currentUser?.id]);

  useEffect(() => {
    if (!chatMode || !chat?.id || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      return;
    }

    let activeUnsub: (() => void) | null = null;
    let isDisposed = false;
    const messagesPath = `support_chats/${chat.id}/messages`;

    const subscribeFallback = () => {
      if (isDisposed) return;
      const fallbackQ = query(
        collection(db, 'support_chats', chat.id, 'messages'),
        where('chatOwnerId', '==', currentUser.id)
      );
      activeUnsub = onSnapshot(
        fallbackQ,
        (snap) => {
          const msgs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as ChatMessage))
            .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
          setMessages(msgs);
          setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
        },
        (fallbackErr) => {
          const info = buildFirestoreErrorInfo(fallbackErr, OperationType.LIST, messagesPath);
          console.error('Messages fetch error:', info);
          setNotice({ type: 'error', text: 'Unable to load chat messages due to permissions. Please refresh and sign in again.' });
        }
      );
    };

    const primaryQ = query(
      collection(db, 'support_chats', chat.id, 'messages'),
      orderBy('timestamp', 'asc')
    );

    activeUnsub = onSnapshot(
      primaryQ,
      (snap) => {
        const msgs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ChatMessage));
        setMessages(msgs);
        setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
      },
      (err: any) => {
        if (err?.code === 'permission-denied') {
          if (activeUnsub) {
            activeUnsub();
            activeUnsub = null;
          }
          subscribeFallback();
          return;
        }
        const info = buildFirestoreErrorInfo(err, OperationType.LIST, messagesPath);
        console.error('Messages fetch error:', info);
      }
    );

    return () => {
      isDisposed = true;
      if (activeUnsub) activeUnsub();
    };
  }, [chatMode, chat?.id, currentUser?.id]);

  const startChat = async () => {
    if (!currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setNotice({ type: 'error', text: 'Please sign in to start a live support chat.' });
      return;
    }
    setNotice(null);
    setChatMode(true);
    if (chat || isStartingChat) return;

    setIsStartingChat(true);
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
        setChat(existingChat);
        return;
      }

      const newChat = {
        ticketNumber: generateRandomTicketId(8),
        userId: currentUser.id,
        username: currentUser.username,
        status: 'open',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        unreadCountAdmin: 0,
        unreadCountUser: 0,
      };
      const res = await addDoc(collection(db, 'support_chats'), newChat);
      setChat({ id: res.id, ...newChat } as SupportChat);
    } catch (err: any) {
      const info = buildFirestoreErrorInfo(err, OperationType.WRITE, 'support_chats');
      console.error('Start chat error:', info);
      setNotice({ type: 'error', text: err?.message || 'Unable to start live chat.' });
    } finally {
      setIsStartingChat(false);
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgInput.trim() || !chat || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) return;

    const text = msgInput.trim();
    setMsgInput('');

    try {
      await addDoc(collection(db, 'support_chats', chat.id, 'messages'), {
        chatId: chat.id,
        chatOwnerId: chat.userId || currentUser.id,
        senderId: currentUser.id,
        senderRole: 'user',
        text,
        timestamp: Date.now(),
      });

      await updateDoc(doc(db, 'support_chats', chat.id), {
        updatedAt: Date.now(),
        unreadCountAdmin: (chat.unreadCountAdmin || 0) + 1,
        status: 'open',
        lastMessage: text.slice(0, 200),
      }).catch(() => {});
    } catch (err: any) {
      setMsgInput(text);
      const info = buildFirestoreErrorInfo(err, OperationType.CREATE, `support_chats/${chat.id}/messages`);
      console.error('Send message error:', info);
      setNotice({ type: 'error', text: err?.message || 'Unable to send message. Please try again.' });
    }
  };

  if (!currentUser) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center">
        <div className="bg-white border border-gray-200 rounded-lg p-8 shadow-xs">
          <h2 className="text-lg font-bold text-gray-900 mb-2">Sign in for Help &amp; Support</h2>
          <p className="text-xs text-gray-500 mb-6">
            Access live support chat, tickets, and identity verification from your account.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('auth')}
            className="px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-xs transition-colors"
          >
            Sign In / Register
          </button>
        </div>
      </div>
    );
  }

  const submitVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!phone.trim() || !docName.trim()) {
      setNotice({ type: 'error', text: 'Please fill out your phone number and select your documents.' });
      return;
    }
    setIsSubmittingVerify(true);
    try {
      await addDoc(collection(db, 'appeals'), {
        userId: currentUser.id,
        reason: 'Verification Request',
        type: 'verification',
        phone,
        email,
        documents: docName,
        status: 'pending',
        createdAt: Date.now(),
      });
      setNotice({
        type: 'success',
        text: 'Verification request submitted successfully. Our team will review your documents soon.',
      });
      setPhone('');
      setDocName('');
      setActiveTab('help');
    } catch (err: any) {
      setNotice({ type: 'error', text: 'Error submitting request: ' + (err?.message || 'Unknown error') });
    } finally {
      setIsSubmittingVerify(false);
    }
  };

  const submitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (!ticketSubject.trim() || !ticketDesc.trim()) return;
    setIsSubmittingTicket(true);
    try {
      const ticketNumber = generateRandomTicketId(8);
      await addDoc(collection(db, 'tickets'), {
        ticketNumber,
        ticketType: 'raised_ticket',
        userId: currentUser.id,
        username: currentUser.username,
        userEmail: currentUser.email || '',
        subject: ticketSubject,
        description: ticketDesc,
        status: 'open',
        createdAt: Date.now(),
      });
      setNotice({ type: 'success', text: `Support ticket #${ticketNumber} raised successfully.` });
      setTicketMode(false);
      setTicketSubject('');
      setTicketDesc('');
    } catch (err: any) {
      setNotice({ type: 'error', text: 'Error raising ticket: ' + (err?.message || 'Unknown error') });
    } finally {
      setIsSubmittingTicket(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 pb-24 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-gray-200 pb-4">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Help & Support</h1>
          <p className="text-sm text-gray-500 mt-1">
            Contact our support team, raise a ticket, or submit identity verification documents.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 bg-gray-100 p-1 rounded-lg border border-gray-200 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              setActiveTab('help');
              setNotice(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              activeTab === 'help'
                ? 'bg-white text-gray-900 shadow-xs border border-gray-200'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Support
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('tickets');
              setChatMode(false);
              setTicketMode(false);
              setNotice(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              activeTab === 'tickets'
                ? 'bg-white text-gray-900 shadow-xs border border-gray-200'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            View Tickets
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('verify');
              setChatMode(false);
              setTicketMode(false);
              setNotice(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              activeTab === 'verify'
                ? 'bg-white text-gray-900 shadow-xs border border-gray-200'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Get Verified
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-lg border flex items-start justify-between gap-3 text-sm ${
            notice.type === 'success'
              ? 'bg-green-50 border-green-200 text-green-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notification"
            className="text-gray-500 hover:text-gray-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {activeTab === 'help' && !chatMode && !ticketMode && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={startChat}
            className="bg-white border border-gray-200 rounded-lg p-6 text-left hover:border-gray-300 shadow-xs transition-colors flex flex-col gap-3"
          >
            <div className="w-10 h-10 bg-gray-100 text-gray-700 rounded-lg border border-gray-200 flex items-center justify-center">
              <MessageCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-gray-900">Live Chat</h3>
              <p className="text-gray-500 text-sm mt-1">
                Chat with our support specialists in real time.
              </p>
            </div>
          </button>

          <div className="bg-white border border-gray-200 rounded-lg p-6 text-left shadow-xs flex flex-col justify-between gap-3">
            <div className="space-y-3">
              <div className="w-10 h-10 bg-gray-100 text-gray-700 rounded-lg border border-gray-200 flex items-center justify-center">
                <Mail className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-gray-900">Email Inquiries</h3>
                <p className="text-xs font-semibold text-emerald-700 mt-1">
                  Average response time : under 2 hours
                </p>
                <p className="text-xs font-bold text-gray-900 mt-1.5">
                  In support, select the email from which your account has been created.
                </p>
              </div>
              <div className="space-y-1.5">
                {(['support@auksion.store', 'information@auksion.store'] as const).map((addr) => (
                  <button
                    key={addr}
                    type="button"
                    onClick={() => setSelectedEmailRecipient(addr)}
                    className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      selectedEmailRecipient === addr
                        ? 'bg-red-50 border-red-400 text-red-700'
                        : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    {addr}
                  </button>
                ))}
              </div>
            </div>
            {selectedEmailRecipient === 'support@auksion.store' ? (
              <a
                href={`mailto:support@auksion.store?subject=${encodeURIComponent('Support Inquiry - Auksion')}&body=${encodeURIComponent(`From: support@auksion.store\nTo: ${currentUser.email || 'user'}\nAccount Username: @${currentUser.username}\n\nPlease write your inquiry below:\n`)}`}
                className="w-full py-2 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold text-center transition-colors"
              >
                Contact Through Email
              </a>
            ) : (
              <a
                href={`mailto:information@auksion.store?subject=${encodeURIComponent('Information Inquiry - Auksion')}`}
                className="w-full py-2 px-3 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-bold text-center transition-colors"
              >
                Email information@auksion.store
              </a>
            )}
          </div>

          <button
            type="button"
            onClick={() => setTicketMode(true)}
            className="bg-white border border-gray-200 rounded-lg p-6 text-left hover:border-gray-300 shadow-xs transition-colors flex flex-col gap-3 cursor-pointer"
          >
            <div className="w-10 h-10 bg-gray-100 text-gray-700 rounded-lg border border-gray-200 flex items-center justify-center">
              <Ticket className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-gray-900">Raise Ticket</h3>
              <p className="text-gray-500 text-sm mt-1">
                Submit a structured ticket with a unique Ticket ID for tracking.
              </p>
            </div>
          </button>
        </div>
      )}

      {activeTab === 'tickets' && (
        <UserTicketsView
          currentUser={currentUser}
          onRaiseTicket={() => {
            setActiveTab('help');
            setTicketMode(true);
            setChatMode(false);
          }}
          onOpenLiveChat={() => {
            setActiveTab('help');
            startChat();
          }}
          onOpenContact={() => onNavigate('contact')}
        />
      )}

      {activeTab === 'help' && chatMode && (
        <div className="bg-white border border-gray-200 rounded-lg shadow-xs overflow-hidden flex flex-col h-[560px]">
          <div className="bg-white border-b border-gray-200 px-4 py-3 flex justify-between items-center">
            <div className="flex items-center gap-2.5 flex-wrap">
              <MessageCircle className="w-5 h-5 text-red-600" />
              <h3 className="font-semibold text-gray-900 text-sm">Live Support Chat</h3>
              {chat && (
                <span className="px-2 py-0.5 rounded-md bg-gray-100 border border-gray-200 font-mono text-[11px] font-bold text-gray-800">
                  Ticket #{formatTicketDisplayId(chat)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setChatMode(false)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900 px-3 py-1.5 rounded-lg border border-gray-200 bg-gray-50 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Close
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50">
            {messages.length === 0 && (
              <div className="text-center py-12 text-sm text-gray-500">
                Start the conversation below. A support agent will reply shortly.
              </div>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.senderId === currentUser.id ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[75%] px-4 py-2.5 rounded-lg text-sm ${
                    m.senderId === currentUser.id
                      ? 'bg-red-600 text-white'
                      : 'bg-white border border-gray-200 text-gray-900'
                  }`}
                >
                  <p>{m.text}</p>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
          <form onSubmit={sendMessage} className="p-4 bg-white border-t border-gray-200 flex gap-2">
            <input
              type="text"
              value={msgInput}
              onChange={(e) => setMsgInput(e.target.value)}
              placeholder="Type your message..."
              className="flex-1 bg-gray-50 border border-gray-200 rounded-lg px-4 py-2 text-sm text-gray-900 outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
            />
            <button
              type="submit"
              aria-label="Send message"
              className="bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-lg flex items-center justify-center transition-colors"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {activeTab === 'help' && ticketMode && (
        <div className="bg-white border border-gray-200 rounded-lg shadow-xs p-6 max-w-2xl mx-auto">
          <div className="flex justify-between items-center mb-6 pb-4 border-b border-gray-200">
            <h2 className="text-lg font-semibold text-gray-900">Raise a Support Ticket</h2>
            <button
              type="button"
              onClick={() => setTicketMode(false)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900 px-3 py-1.5 rounded-lg border border-gray-200 bg-gray-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Cancel
            </button>
          </div>
          <form onSubmit={submitTicket} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Subject</label>
              <input
                type="text"
                value={ticketSubject}
                onChange={(e) => setTicketSubject(e.target.value)}
                required
                placeholder="Brief summary of the issue"
                className="w-full border border-gray-200 bg-gray-50 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Description</label>
              <textarea
                value={ticketDesc}
                onChange={(e) => setTicketDesc(e.target.value)}
                required
                rows={4}
                placeholder="Provide full details so our team can assist quickly..."
                className="w-full border border-gray-200 bg-gray-50 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={isSubmittingTicket}
              className="w-full bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-semibold py-2.5 px-4 rounded-lg text-sm transition-colors"
            >
              {isSubmittingTicket ? 'Submitting...' : 'Submit Ticket'}
            </button>
          </form>
        </div>
      )}

      {activeTab === 'verify' && (
        <div className="bg-white border border-gray-200 rounded-lg shadow-xs p-6 max-w-2xl mx-auto">
          {currentUser.isVerified ? (
            <div className="text-center py-8 space-y-3">
              <div className="w-14 h-14 bg-green-50 text-green-600 border border-green-200 rounded-lg flex items-center justify-center mx-auto">
                <ShieldCheck className="w-7 h-7" />
              </div>
              <h2 className="text-xl font-semibold text-gray-900">Your account is verified</h2>
              <p className="text-gray-500 text-sm max-w-md mx-auto">
                You already hold an active verified badge and full bidding privileges.
              </p>
            </div>
          ) : (
            <>
              <div className="mb-6 pb-4 border-b border-gray-200">
                <h2 className="text-lg font-semibold text-gray-900">Request Identity Verification</h2>
                <p className="text-gray-500 mt-1 text-sm">
                  Submit your details and supporting documents to receive a verified badge on your profile.
                </p>
              </div>
              <form onSubmit={submitVerification} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="w-full border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Phone Number</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    required
                    placeholder="+91 98765 43210"
                    className="w-full border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Documents (ID, Driving License, Photo)
                  </label>
                  <label className="flex items-center gap-3 w-full border border-dashed border-gray-300 rounded-lg px-4 py-3 bg-gray-50 hover:bg-gray-100 cursor-pointer transition-colors">
                    <Upload className="w-4 h-4 text-gray-500 shrink-0" />
                    <span className="text-sm text-gray-700 truncate">
                      {docName || 'Select supporting document files'}
                    </span>
                    <input
                      type="file"
                      onChange={(e) => setDocName(e.target.files?.[0]?.name || 'uploaded_docs.pdf')}
                      multiple
                      className="hidden"
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={isSubmittingVerify}
                  className="w-full bg-red-600 hover:bg-red-700 disabled:bg-gray-300 text-white font-semibold py-2.5 px-4 rounded-lg text-sm transition-colors mt-2"
                >
                  {isSubmittingVerify ? 'Submitting...' : 'Submit Documents'}
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
};
