import React, { useState, useEffect } from 'react';
import {
  MessageCircle,
  Ticket as TicketIcon,
  PhoneCall,
  FileText,
  Copy,
  Check,
  Mail,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { User, SupportChat, ChatMessage } from '../types';
import {
  auth,
  db,
  collection,
  query,
  where,
  onSnapshot,
  OperationType,
  buildFirestoreErrorInfo,
} from '../firebase';
import { authFetch } from '../utils/apiClient';
import { formatTicketDisplayId } from '../utils/ticketHelpers';

export type TicketSectionKey = 'all' | 'live_chat' | 'raised_ticket' | 'priority_call' | 'inquiry';

interface UserTicketsViewProps {
  currentUser: User | null;
  onRaiseTicket?: () => void;
  onOpenAiAssistant?: () => void;
  onOpenContact?: () => void;
  onOpenLiveChat?: () => void;
}

export const UserTicketsView: React.FC<UserTicketsViewProps> = ({
  currentUser,
  onRaiseTicket,
  onOpenAiAssistant,
  onOpenContact,
  onOpenLiveChat,
}) => {
  const [activeSectionTab, setActiveSectionTab] = useState<TicketSectionKey>('all');
  const [tickets, setTickets] = useState<any[]>([]);
  const [liveChats, setLiveChats] = useState<SupportChat[]>([]);
  const [inquiries, setInquiries] = useState<any[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedChatId, setExpandedChatId] = useState<string | null>(null);
  const [expandedChatMessages, setExpandedChatMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    if (!currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setTickets([]);
      setLiveChats([]);
      setInquiries([]);
      return;
    }

    const uid = currentUser.id;
    const localGuestEmail = localStorage.getItem('autobid_ai_guest_email') || '';
    const targetEmail = (currentUser.email || localGuestEmail || '').toLowerCase().trim();

    // 1. Tickets (Raised Tickets + Priority Call Tickets)
    const ticketsQ = query(collection(db, 'tickets'), where('userId', '==', uid));
    const unsubTickets = onSnapshot(
      ticketsQ,
      (snap) => {
        const fsTickets: any[] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        authFetch(`/api/tickets/user?userId=${encodeURIComponent(uid)}&email=${encodeURIComponent(targetEmail)}`)
          .then((res) => res.json())
          .then((srvData) => {
            const srvList = srvData?.tickets || [];
            const map = new Map<string, any>();
            fsTickets.forEach((t) => map.set(t.id, t));
            srvList.forEach((t: any) => {
              if (!map.has(t.id)) map.set(t.id, t);
            });
            const merged = Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            setTickets(merged);
          })
          .catch(() => {
            fsTickets.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            setTickets(fsTickets);
          });
      },
      (err) => {
        console.warn('Tickets listener note:', buildFirestoreErrorInfo(err, OperationType.LIST, 'tickets'));
        authFetch(`/api/tickets/user?userId=${encodeURIComponent(uid)}&email=${encodeURIComponent(targetEmail)}`)
          .then((res) => res.json())
          .then((srvData) => {
            if (srvData?.tickets) setTickets(srvData.tickets);
          })
          .catch(() => {});
      }
    );

    // 2. Live Chat Conversations
    const chatsQ = query(collection(db, 'support_chats'), where('userId', '==', uid));
    const unsubChats = onSnapshot(
      chatsQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as SupportChat))
          .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
        setLiveChats(list);
      },
      (err) => {
        console.warn('Support chats listener note:', buildFirestoreErrorInfo(err, OperationType.LIST, 'support_chats'));
      }
    );

    // 3. Inquiry Tickets (Send Us an Inquiry)
    const inquiriesQ = query(collection(db, 'contact_inquiries'), where('userId', '==', uid));
    const unsubInquiries = onSnapshot(
      inquiriesQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
        setInquiries(list);
      },
      (err) => {
        console.warn('Inquiries listener note:', buildFirestoreErrorInfo(err, OperationType.LIST, 'contact_inquiries'));
      }
    );

    return () => {
      unsubTickets();
      unsubChats();
      unsubInquiries();
    };
  }, [currentUser?.id, currentUser?.email]);

  useEffect(() => {
    if (!expandedChatId || !currentUser?.id || auth.currentUser?.uid !== currentUser.id) {
      setExpandedChatMessages([]);
      return;
    }

    let unsub: (() => void) | null = null;
    const msgCol = collection(db, 'support_chats', expandedChatId, 'messages');
    unsub = onSnapshot(
      msgCol,
      (snap) => {
        const msgs = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as ChatMessage))
          .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        setExpandedChatMessages(msgs);
      },
      (err: any) => {
        if (err?.code === 'permission-denied') {
          if (unsub) unsub();
          const fallbackQ = query(msgCol, where('chatOwnerId', '==', currentUser.id));
          unsub = onSnapshot(
            fallbackQ,
            (snap) => {
              const msgs = snap.docs
                .map((d) => ({ id: d.id, ...d.data() } as ChatMessage))
                .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
              setExpandedChatMessages(msgs);
            },
            () => {}
          );
        }
      }
    );

    return () => {
      if (unsub) unsub();
    };
  }, [expandedChatId, currentUser?.id]);

  const handleCopy = (val: string) => {
    navigator.clipboard.writeText(val);
    setCopiedId(val);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const priorityCallTickets = [
    ...tickets.filter((t) => t.ticketType === 'priority_call'),
    ...inquiries.filter((i) => i.ticketType === 'priority_call'),
  ].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const raisedTickets = tickets.filter((t) => t.ticketType !== 'priority_call');
  const inquiryTickets = inquiries.filter((i) => i.ticketType !== 'priority_call');
  const totalCount = liveChats.length + raisedTickets.length + priorityCallTickets.length + inquiryTickets.length;

  const renderTicketIdBadge = (item: { ticketNumber?: string; id?: string }) => {
    const code = formatTicketDisplayId(item);
    return (
      <div className="inline-flex items-center gap-1.5 bg-gray-100 px-2.5 py-1 rounded-lg font-mono text-[11px] border border-gray-200">
        <span className="text-gray-500">Ticket ID:</span>
        <strong className="text-gray-900 select-all">{code}</strong>
        <button
          type="button"
          onClick={() => handleCopy(code)}
          title="Copy Ticket ID"
          className="text-red-600 hover:text-red-700 cursor-pointer ml-0.5"
        >
          {copiedId === code ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
    );
  };

  const renderStatusBadge = (status?: string) => {
    const s = (status || 'open').toLowerCase();
    const isResolved = s === 'closed' || s === 'resolved' || s === 'completed';
    return (
      <span
        className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold uppercase shrink-0 border ${
          isResolved
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : s === 'active' || s === 'in_progress'
            ? 'bg-blue-50 text-blue-700 border-blue-200'
            : 'bg-amber-50 text-amber-800 border-amber-200'
        }`}
      >
        {status || 'open'}
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Summary Banner */}
      <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-2xl p-5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="font-bold text-base text-white">Your Support Tickets &amp; Requests ({totalCount})</h3>
          <p className="text-xs text-gray-300 mt-0.5">
            {currentUser?.email ? `Associated with ${currentUser.email}` : 'Track all requests raised on AutoBid'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenAiAssistant && (
            <button
              type="button"
              onClick={onOpenAiAssistant}
              className="px-3 py-1.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white font-bold rounded-xl text-xs transition cursor-pointer"
            >
              Ask AI Assistant
            </button>
          )}
          {onRaiseTicket && (
            <button
              type="button"
              onClick={onRaiseTicket}
              className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl text-xs transition cursor-pointer"
            >
              + Raise Ticket
            </button>
          )}
        </div>
      </div>

      {/* Email Inquiries Exclusion Note */}
      <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl flex items-start gap-2.5 text-xs text-blue-900">
        <Mail className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong>Note on Email Inquiries:</strong> Direct emails sent to{' '}
          <strong>support@auksion.store</strong> or <strong>information@auksion.store</strong> from your mail client are not shown here because drafts vs sent emails cannot be verified automatically.
        </p>
      </div>

      {/* Section Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { key: 'all' as TicketSectionKey, label: `All (${totalCount})` },
          { key: 'live_chat' as TicketSectionKey, label: `Live Chat Conversations (${liveChats.length})` },
          { key: 'raised_ticket' as TicketSectionKey, label: `Raised Tickets (${raisedTickets.length})` },
          { key: 'priority_call' as TicketSectionKey, label: `Priority Call Tickets (${priorityCallTickets.length})` },
          { key: 'inquiry' as TicketSectionKey, label: `Inquiry Tickets (${inquiryTickets.length})` },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveSectionTab(tab.key)}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer border ${
              activeSectionTab === tab.key
                ? 'bg-gray-900 text-white border-gray-900 shadow-xs'
                : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* SECTION 1: LIVE CHAT CONVERSATIONS */}
      {(activeSectionTab === 'all' || activeSectionTab === 'live_chat') && (
        <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-3.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageCircle className="w-4 h-4 text-red-600" />
              <h4 className="font-bold text-sm text-gray-900">Live Chat Conversations ({liveChats.length})</h4>
            </div>
            {onOpenLiveChat && (
              <button
                type="button"
                onClick={onOpenLiveChat}
                className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
              >
                Open Live Chat
              </button>
            )}
          </div>
          {liveChats.length === 0 ? (
            <p className="p-5 text-xs text-gray-500">No live chat conversations started yet.</p>
          ) : (
            <div className="divide-y divide-gray-100">
              {liveChats.map((c) => {
                const isExpanded = expandedChatId === c.id;
                return (
                  <div key={c.id} className="p-4 sm:p-5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        {renderTicketIdBadge(c)}
                        <span className="text-sm font-bold text-gray-900">Live Support Conversation</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {renderStatusBadge(c.status)}
                        <button
                          type="button"
                          onClick={() => setExpandedChatId(isExpanded ? null : c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg cursor-pointer"
                        >
                          <span>{isExpanded ? 'Hide Messages' : 'View Messages'}</span>
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                    <div className="text-xs text-gray-500 flex flex-wrap gap-3">
                      <span>Started: {new Date(c.createdAt || Date.now()).toLocaleString()}</span>
                      {c.updatedAt && <span>Last Activity: {new Date(c.updatedAt).toLocaleString()}</span>}
                    </div>
                    {c.lastMessage && (
                      <p className="text-xs text-gray-700 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                        <span className="font-semibold text-gray-500">Latest message: </span>
                        {c.lastMessage}
                      </p>
                    )}
                    {isExpanded && (
                      <div className="mt-2 p-3 bg-gray-50 border border-gray-200 rounded-xl space-y-2 max-h-56 overflow-y-auto">
                        {expandedChatMessages.length === 0 ? (
                          <p className="text-xs text-gray-400 text-center py-2">No messages in this conversation yet.</p>
                        ) : (
                          expandedChatMessages.map((m) => (
                            <div
                              key={m.id}
                              className={`flex ${m.senderId === currentUser?.id ? 'justify-end' : 'justify-start'}`}
                            >
                              <div
                                className={`max-w-[80%] px-3 py-2 rounded-lg text-xs ${
                                  m.senderId === currentUser?.id
                                    ? 'bg-red-600 text-white'
                                    : 'bg-white border border-gray-200 text-gray-900'
                                }`}
                              >
                                <span className="block text-[10px] opacity-75 mb-0.5 uppercase">
                                  {m.senderId === currentUser?.id ? 'You' : m.senderRole || 'Support'}
                                </span>
                                <p>{m.text}</p>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: RAISED TICKETS */}
      {(activeSectionTab === 'all' || activeSectionTab === 'raised_ticket') && (
        <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-3.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TicketIcon className="w-4 h-4 text-indigo-600" />
              <h4 className="font-bold text-sm text-gray-900">Raised Tickets ({raisedTickets.length})</h4>
            </div>
            {onRaiseTicket && (
              <button
                type="button"
                onClick={onRaiseTicket}
                className="text-xs font-bold text-indigo-600 hover:underline cursor-pointer"
              >
                + Raise New Ticket
              </button>
            )}
          </div>
          {raisedTickets.length === 0 ? (
            <p className="p-5 text-xs text-gray-500">No direct support tickets raised yet.</p>
          ) : (
            <div className="divide-y divide-gray-100">
              {raisedTickets.map((ticket) => (
                <div key={ticket.id} className="p-4 sm:p-5 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {renderTicketIdBadge(ticket)}
                      <span className="font-bold text-sm text-gray-900">{ticket.subject}</span>
                      {ticket.source === 'ai_agent' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-purple-100 text-purple-700 border border-purple-200">
                          AI Escalated
                        </span>
                      )}
                      {ticket.category && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-600">
                          {String(ticket.category).replace(/_/g, ' ')}
                        </span>
                      )}
                    </div>
                    {renderStatusBadge(ticket.status)}
                  </div>
                  <div className="text-xs text-gray-500">
                    Created: {ticket.createdAt ? new Date(ticket.createdAt).toLocaleString() : 'Recently'}
                  </div>
                  {ticket.description && (
                    <p className="text-xs text-gray-700 bg-gray-50 p-3 rounded-xl border border-gray-100 whitespace-pre-wrap">
                      {ticket.description}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: PRIORITY CALL TICKETS */}
      {(activeSectionTab === 'all' || activeSectionTab === 'priority_call') && (
        <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-3.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <PhoneCall className="w-4 h-4 text-emerald-600" />
              <h4 className="font-bold text-sm text-gray-900">Priority Call Tickets ({priorityCallTickets.length})</h4>
            </div>
            {onOpenContact && (
              <button
                type="button"
                onClick={onOpenContact}
                className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
              >
                Request Callback
              </button>
            )}
          </div>
          {priorityCallTickets.length === 0 ? (
            <p className="p-5 text-xs text-gray-500">No priority hotline callback requests submitted yet.</p>
          ) : (
            <div className="divide-y divide-gray-100">
              {priorityCallTickets.map((callTicket) => (
                <div key={callTicket.id} className="p-4 sm:p-5 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {renderTicketIdBadge(callTicket)}
                      <span className="font-bold text-sm text-gray-900">
                        {callTicket.subject || 'Priority Callback Request'}
                      </span>
                    </div>
                    {renderStatusBadge(callTicket.status)}
                  </div>
                  <div className="flex flex-wrap gap-3 text-xs text-gray-600">
                    <span>
                      Phone: <strong className="font-mono text-gray-900">{callTicket.phoneNumber || callTicket.phone || 'N/A'}</strong>
                    </span>
                    {callTicket.scheduledDate && (
                      <span>
                        Date: <strong className="text-gray-900">{callTicket.scheduledDate}</strong>
                      </span>
                    )}
                    {callTicket.scheduledTimeSlot && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                        Call Window: {callTicket.scheduledTimeSlot}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500">
                    Submitted: {callTicket.createdAt ? new Date(callTicket.createdAt).toLocaleString() : 'Recently'}
                  </div>
                  {(callTicket.description || callTicket.message) && (
                    <p className="text-xs text-gray-700 bg-gray-50 p-3 rounded-xl border border-gray-100 whitespace-pre-wrap">
                      {callTicket.description || callTicket.message}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION 4: INQUIRY TICKETS (Send Us an Inquiry) */}
      {(activeSectionTab === 'all' || activeSectionTab === 'inquiry') && (
        <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-3.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-amber-600" />
              <h4 className="font-bold text-sm text-gray-900">Inquiry Tickets ({inquiryTickets.length})</h4>
            </div>
            {onOpenContact && (
              <button
                type="button"
                onClick={onOpenContact}
                className="text-xs font-bold text-amber-700 hover:underline cursor-pointer"
              >
                Send Us an Inquiry
              </button>
            )}
          </div>
          {inquiryTickets.length === 0 ? (
            <p className="p-5 text-xs text-gray-500">No inquiry form tickets submitted yet.</p>
          ) : (
            <div className="divide-y divide-gray-100">
              {inquiryTickets.map((inq) => (
                <div key={inq.id} className="p-4 sm:p-5 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {renderTicketIdBadge(inq)}
                      <span className="font-bold text-sm text-gray-900">{inq.subject || 'Inquiry'}</span>
                    </div>
                    {renderStatusBadge(inq.status)}
                  </div>
                  <div className="text-xs text-gray-500 flex flex-wrap gap-3">
                    <span>Submitted: {inq.createdAt ? new Date(inq.createdAt).toLocaleString() : 'Recently'}</span>
                    {inq.phone && inq.phone !== 'N/A' && <span>Phone: {inq.phone}</span>}
                  </div>
                  {inq.message && (
                    <p className="text-xs text-gray-700 bg-gray-50 p-3 rounded-xl border border-gray-100 whitespace-pre-wrap">
                      {inq.message}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
