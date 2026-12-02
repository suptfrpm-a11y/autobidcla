export interface TermsSection {
  id: string;
  number: string;
  title: string;
  summary: string;
  clauses: string[];
}

export const TERMS_VERSION = '5.0';
export const TERMS_EFFECTIVE_DATE = 'November 2026';

export const AUTOBID_TERMS_SECTIONS: TermsSection[] = [
  {
    id: 'eligibility-accounts',
    number: '1',
    title: 'Eligibility, Registration & Unique Identity (@username)',
    summary: 'Account ownership, age requirements, and one-of-a-kind handle rules.',
    clauses: [
      'You must be at least 18 years of age and legally capable of entering into binding contracts to register, bid, buy, transfer funds, or list vehicles on AutoBid.',
      'Each account requires a verified email address (or authorized Google sign-in) and a globally unique @username handle containing lowercase letters, numbers, underscores (_), or periods (.). Impersonating other members, dealers, or staff is prohibited.',
      'You are responsible for safeguarding your credentials and active sessions. AutoBid logs active login devices for security transparency, and administrators may revoke compromised or abusive sessions.'
    ]
  },
  {
    id: 'kyc-verification',
    number: '2',
    title: 'Two-Step Identity & Phone (OTP) Verification',
    summary: 'Why KYC is required before bidding or selling high-value vehicles.',
    clauses: [
      'Although new members may explore the marketplace before completing verification, placing bids, making direct vehicle purchases, and publishing listings require verified identity compliance.',
      'Step 1 verifies your active mobile number via Firebase One-Time Password (OTP). Step 2 collects official government identification (PAN Card and/or National ID such as Aadhaar, Voter ID, or Passport) for compliance review.',
      'Submitting forged, altered, or third-party identity documents results in immediate suspension or permanent account blacklisting.'
    ]
  },
  {
    id: 'auctions-direct-sales',
    number: '3',
    title: 'Live Auctions, Upcoming Pre-Bids & Direct Sales',
    summary: 'Irrevocable offers, anti-sniping timer extensions, and chronological bid ledgers.',
    clauses: [
      'Every bid submitted in an Upcoming or Live Auction room is a legally binding, irrevocable commitment to purchase the vehicle at the submitted price. Bids cannot be retracted once recorded in the bid history ledger.',
      'Anti-Sniping Policy: Valid bids placed within the final thirty (30) seconds of a live auction automatically extend the countdown timer by thirty (30) seconds to guarantee fair price discovery.',
      'For Direct Sale listings, buyers commit at the listed Buy-Now price subject to seller confirmation and escrow settlement. Winning an auction at or above the reserve price obligates settlement within forty-eight (48) hours.'
    ]
  },
  {
    id: 'wallet-escrow-transfers',
    number: '4',
    title: 'Virtual Wallet, CT Account Deposits & Member Transfers',
    summary: 'Security deposits, Razorpay top-ups, 0.1% commission, and peer wallet transfers.',
    clauses: [
      'Wallet deposits in INR are processed via CT Account / Razorpay payment gateways and credited as virtual wallet funds. Bidding requires adequate verified deposit balance to deter non-performing offers.',
      'Completed vehicle sales and platform services (such as listing boosts or Stock Insights access) are subject to transparent platform commissions (0.1% on completed vehicle settlements) credited to CT Collection.',
      'Virtual fund transfers between members via profile tools or direct chat are final once confirmed. Ensure you verify the recipient @username and details before authorizing any transfer.'
    ]
  },
  {
    id: 'seller-obligations',
    number: '5',
    title: 'Seller Representations, Vehicle Disclosures & RC Records',
    summary: 'Truthful VIN, odometer, damage disclosure, and registration card standards.',
    clauses: [
      'Sellers represent that they hold lawful ownership or documented authority to sell every listed vehicle free of undisclosed liens, theft claims, or legal encumbrances.',
      'Listings must accurately state the VIN, odometer reading, registration number, RC card documentation, and any primary or secondary damage (Collision, Flood, Mechanical, Hail, or Theft Recovery).',
      'Misrepresentation of mileage, title status, or major structural defects entitles the buyer to escrow freeze and Inconvenience & Discrepancy Protection review within 48 hours of delivery.'
    ]
  },
  {
    id: 'privacy-safety-moderation',
    number: '6',
    title: 'Account Privacy, Location Visibility, Blocking & Reporting',
    summary: 'Private account controls, hidden self-location, blocking, and moderation.',
    clauses: [
      'Members may switch between Public and Private Account visibility in Settings at any time. Private accounts restrict subscribers, subscription lists, and profile activity to approved subscribers.',
      'To protect personal privacy, your account origin location is hidden from your own profile view and may only be surfaced alongside account creation date in other members’ profile inspection tools.',
      'You may block or report any member or listing for fraud, harassment, or policy violations. Blocked members cannot interact with you in search or direct messaging.'
    ]
  },
  {
    id: 'enforcement-data',
    number: '7',
    title: 'Prohibited Conduct, Suspensions & Data Protection',
    summary: 'Zero-tolerance anti-fraud enforcement and strict PII isolation.',
    clauses: [
      'Shill bidding, bid manipulation, harassment in Direct Chat, or payment default may result in forfeiture of bidding deposits, temporary or permanent suspension, and legal referral.',
      'Sensitive KYC numbers, verified phone records, and wallet balances are strictly isolated in protected backend storage and never sold to unauthorized third parties.',
      'Users may export their account data, raise support tickets, appeal account actions, or request account deletion through Settings and Customer Support.'
    ]
  }
];
