export const PRIORITY_CALL_SUBJECTS = [
  'Account Related Issue',
  'Payments, Deposit & Refund Related Issue',
  'Account Verification Issue',
  'Seller / Buyer Listing Support',
  'Other',
] as const;

export type PriorityCallSubject = (typeof PRIORITY_CALL_SUBJECTS)[number];

export interface CallTimeSlot {
  value: string;
  label: string;
  startHour: number;
  endHour: number;
}

/**
 * Generates a unique 7-8 character alphanumeric Ticket ID combining uppercase letters and digits.
 */
export function generateRandomTicketId(length: 7 | 8 = 8): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '0123456789';
  const all = letters + digits;
  const chars: string[] = [
    letters[Math.floor(Math.random() * letters.length)],
    letters[Math.floor(Math.random() * letters.length)],
    digits[Math.floor(Math.random() * digits.length)],
    digits[Math.floor(Math.random() * digits.length)],
  ];
  for (let i = chars.length; i < length; i++) {
    chars.push(all[Math.floor(Math.random() * all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function formatHour12(hour24: number): string {
  const normalized = ((hour24 % 24) + 24) % 24;
  if (normalized === 0) return '12AM';
  if (normalized < 12) return `${normalized}AM`;
  if (normalized === 12) return '12PM';
  return `${normalized - 12}PM`;
}

export function toLocalDateInputString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getTomorrowLocalDateString(now: Date = new Date()): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return toLocalDateInputString(tomorrow);
}

/**
 * Working hours for outgoing calls: 7AM to 11PM, 7 days a week.
 * When selecting today's date (or when an ongoing request exists), the present 4 hours are excluded
 * so only slots at least 4 hours ahead (e.g. 2PM -> 6PM-7PM onward) are selectable today.
 */
export function getAvailableCallTimeSlots(dateStr: string, now: Date = new Date()): CallTimeSlot[] {
  const todayStr = toLocalDateInputString(now);
  const minHourToday = now.getHours() + 4;
  const startMinHour = dateStr === todayStr ? Math.max(7, minHourToday) : 7;

  const slots: CallTimeSlot[] = [];
  for (let h = startMinHour; h <= 22; h++) {
    const label = `${formatHour12(h)}-${formatHour12(h + 1)}`;
    slots.push({
      value: label,
      label: dateStr === todayStr ? `${label} (Today)` : label,
      startHour: h,
      endHour: h + 1,
    });
  }
  return slots;
}

export function formatTicketDisplayId(record: { ticketNumber?: string; ticketCode?: string; id?: string }): string {
  return String(record.ticketNumber || record.ticketCode || record.id || 'N/A');
}
