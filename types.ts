export enum DamageType {
  COLLISION = 'Collision',
  FLOOD = 'Flood',
  THEFT = 'Theft Recovery',
  HAIL = 'Hail',
  NORMAL = 'Normal Wear',
  MECHANICAL = 'Mechanical',
}

export enum VehicleStatus {
  PENDING_REVIEW = 'Pending Review',
  UPCOMING = 'Upcoming',
  LIVE = 'Live Auction',
  SOLD = 'Sold',
  DIRECT_SALE = 'Direct Sale',
  BLACKLISTED = 'Blacklisted',
}

export type UserRole = 'admin' | 'finance' | 'accountant' | 'support' | 'employee' | 'user';

export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected';
export type IdDocumentType = 'pan_card' | 'national_id' | 'both';

export interface PhoneEmailVerificationData {
  countryCode?: string;
  phoneNumber?: string;
  fullPhoneNumber?: string;
  firstName?: string;
  lastName?: string;
  userJsonUrl?: string;
  verifiedAt?: number;
}

export interface User {
  id: string;
  username: string;
  email?: string;
  fullName: string;
  avatarUrl: string;
  bannerUrl?: string;
  followers: number;
  following: number;
  bio: string;
  website?: string;
  isVerified?: boolean;
  verificationStatus?: VerificationStatus;
  verifiedAt?: number;
  idDocumentType?: IdDocumentType;
  panNumber?: string;
  nationalIdNumber?: string;
  role?: UserRole;
  deposits?: number;
  heldDeposits?: number;
  commissionDebt?: number;
  createdAt?: number;
  isDeleted?: boolean;
  suspensionStatus?: 'none' | 'temporary' | 'permanent';
  totalCommissionPaid?: number;
  followingIds?: string[];
  followersIds?: string[];
  phoneNumber?: string;
  phoneVerified?: boolean;
  phoneVerifiedAt?: number;
  phoneVerificationMethod?: 'phone_email_otp' | 'firebase_otp' | string;
  phoneEmailData?: PhoneEmailVerificationData;
  telegramUsername?: string;
  telegramUserId?: string;
  telegramVerified?: boolean;
  telegramVerifiedAt?: number;
  agreedToTerms?: boolean;
  agreedToTermsAt?: number;
  onboardingCompleted?: boolean;
  onboardingCompletedAt?: number;
  onboardingStep?: number;
  hasStockInsightsAccess?: boolean;
  stockInsightsUnlockedAt?: number;
  isRevoked?: boolean;
  sessionRevokedAt?: number;
  loginTime?: number;
  isPrivate?: boolean;
  preferredLanguage?: string;
  preferredTheme?: 'light' | 'dark';
  textSizePx?: number;
  blockedUserIds?: string[];
  createdState?: string;
  createdCountry?: string;
  createdDistrict?: string;
}

export interface UpcomingBid {
  userId: string;
  username: string;
  amount: number;
  timestamp: number;
}

export interface Vehicle {
  id: string;
  stockNumber?: string; // 8-9 digit unique stock number
  stockId?: string;
  ownerId?: string; // Link to a User
  ownerUsername?: string; // Quick reference to the owner's username
  ownerName?: string;
  ownerEmail?: string;
  ownerPhone?: string;
  year: number;
  make: string;
  model: string;
  color?: string;
  bodyType?: string;
  vehicleType?: string;
  vin: string;
  odometer: number;
  primaryDamage: DamageType;
  secondaryDamage?: string;
  estRetailValue: number;
  currentBid: number;
  startingPrice?: number;
  buyNowPrice?: number;
  location: string;
  imageSeed: number; 
  images?: string[];
  coverImageIndex?: number;
  views?: number;
  interestedCount?: number;
  soldVia?: "bid" | "direct" | "live";
  isBoosted?: boolean;
  status: VehicleStatus;
  startTime?: number;
  endTime: number; 
  watchCount: number;
  hasKeys: boolean;
  engine: string;
  transmission: string;
  drive: string;
  topSpeed?: string;
  mpg?: string;
  fuelType?: string;
  condition?: string;
  description?: string;
  liveBidDuration?: number;
  listingFee?: number;
  boostOption?: string;
  isUnderInsurance?: boolean;
  hasIssues?: boolean;
  issueDescription?: string;
  vehicleNumber?: string;
  hasRegistrationCard?: boolean;
  rcCardUrl?: string;
  rcCardNumber?: string;
  rcCardStoragePath?: string;
  
  // Upcoming auction pre-bids & live bidding state
  upcomingBids?: UpcomingBid[];
  liveParticipants?: string[];
  firstBidderId?: string;
  heldAmount?: number;
  heldBidderId?: string;
  firstBidderUsername?: string;
  hasStartedLive?: boolean;
  
  // Selling Mode & Expiry (Auction vs Sell Without Auction / Direct Sale)
  listingType?: 'auction' | 'direct';
  directPrice?: number;
  listedAt?: number;
  expiresAt?: number;
  isBlacklisted?: boolean;
  isConcluded?: boolean;
  concludedAt?: number;
  isRestricted?: boolean;
  isShadowBanned?: boolean;
  isDeleted?: boolean;
  restrictionReason?: string;
  
  // Real Viewer, Wishlist and Like User Tracking
  viewersList?: { userId: string; username: string; fullName?: string; avatarUrl?: string; timestamp: number }[];
  wishlistUsers?: { userId: string; username: string; fullName?: string; avatarUrl?: string; timestamp: number }[];
  likesList?: { userId: string; username: string; fullName?: string; avatarUrl?: string; timestamp: number }[];
  likesCount?: number;
  
  // User specific fields (contextual to the viewer)
  isOwner?: boolean; // If true, viewer owns this
  isWatchlisted?: boolean;
  isLiked?: boolean;
  userBidStatus?: 'none' | 'winning' | 'outbid' | 'won' | 'lost';
  winningUserId?: string;
  winningUsername?: string;
  bidUserIds?: string[];
  boostPlan?: string;
  finalSoldPrice?: number;
  commissionAmount?: number;
  extensionCount?: number;
  lastBidAt?: number;
  isCompromised?: boolean;
  dealStatus?: DealStatus;
  compromisedAt?: number;
}

export interface LiveBidderEntry {
  userId: string;
  username: string;
  fullName?: string;
  avatarUrl?: string;
  amount: number;
  timestamp: number;
  bidCount?: number;
}

export interface Bid {
  id?: string;
  vehicleId: string;
  userId?: string;
  bidderId?: string;
  username?: string;
  bidderUsername?: string;
  amount: number;
  timestamp: number;
  type?: string;
}

export type TicketStatus = 'open' | 'closed';

export interface SupportTicket {
  id: string;
  ticketNumber?: string;
  ticketType?: 'raised_ticket' | 'priority_call';
  userId: string;
  userEmail?: string;
  category?: string;
  subject: string;
  description: string;
  callerName?: string;
  phoneNumber?: string;
  scheduledDate?: string;
  scheduledTimeSlot?: string;
  status: TicketStatus;
  createdAt: number;
}

export interface AccountAppeal {
  id: string;
  userId: string;
  reason: string;
  type?: 'suspension' | 'verification' | 'account_deletion';
  phone?: string;
  email?: string;
  documents?: string;
  status: 'pending' | 'reviewed' | 'resolved';
  createdAt: number;
}

export interface SupportChat {
  id: string;
  ticketNumber?: string;
  userId: string;
  username: string;
  status: 'open' | 'active' | 'closed';
  createdAt: number;
  updatedAt: number;
  unreadCountAdmin?: number;
  unreadCountUser?: number;
  lastMessage?: string;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  chatOwnerId?: string;
  senderId: string;
  senderRole: string;
  text: string;
  timestamp: number;
}

export interface WalletTransaction {
  id: string;
  transactionId?: string;
  userId: string;
  username?: string;
  userEmail?: string;
  phoneNumber?: string;
  type: 'deposit' | 'admin_add' | 'admin_deduct' | 'commission_deduct' | string;
  amount: number;
  description: string;
  timestamp: number;
  status: 'success' | 'pending' | 'failed';
  paymentMethod?: 'upi' | 'card' | 'netbanking' | 'wallet' | 'other' | string;
  paymentMethodDetails?: string;
  paymentId?: string;
  orderId?: string;
  gatewayOrderNumber?: string;
  autobidOrderId?: string;
  utr?: string;
  failureReason?: string;
  balanceAfter?: number;
  channel?: string;
  gatewayResponse?: any;
}

export interface VerificationRequest {
  id: string;
  userId: string;
  username: string;
  userEmail?: string;
  userFullName?: string;
  phoneNumber?: string;
  phoneVerified?: boolean;
  phoneVerifiedAt?: number;
  phoneVerificationMethod?: 'phone_email_otp' | 'firebase_otp' | string;
  phoneEmailData?: PhoneEmailVerificationData;
  telegramUsername?: string;
  telegramUserId?: string;
  telegramVerified?: boolean;
  telegramVerifiedAt?: number;
  verificationMethod?: 'phone' | 'telegram' | 'both';
  documentType: IdDocumentType; // 'pan_card' | 'national_id' | 'both'
  
  // PAN Card Details
  panNumber?: string;
  panCardName?: string;
  panCardPhotoUrl?: string; // photo/scan
  
  // National ID Details (Aadhaar / Voter ID / Passport / Driving License)
  nationalIdType?: string; // 'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License'
  nationalIdNumber?: string;
  nationalIdName?: string;
  nationalIdPhotoUrl?: string; // front photo
  nationalIdBackPhotoUrl?: string; // back photo
  
  // General Info
  dob?: string;
  status: VerificationStatus; // 'pending' | 'verified' | 'rejected'
  submittedAt: number;
  reviewedAt?: number;
  reviewedBy?: string;
  reviewNote?: string;
  rejectionReason?: string;
  
  // AI Pre-validation
  aiValidationStatus?: 'passed' | 'warning' | 'failed' | 'not_applicable';
  aiConfidence?: number;
  aiNotes?: string;
}

export interface AuditLog {
  id: string;
  adminId: string;
  adminEmail: string;
  adminRole?: string;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  timestamp: number;
}

export interface CarouselSlide {
  id: string;
  title?: string;
  subtitle?: string;
  imageUrl: string;
  targetUrl?: string;
  badge?: string;
  ctaText?: string;
}

export interface ContentBanner {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  targetUrl?: string;
  position: 'hero' | 'top_bar' | 'footer' | 'popup';
  isActive: boolean;
  createdAt: number;
  updatedAt?: number;
  isCarousel?: boolean;
  slides?: CarouselSlide[];
  badge?: string;
  ctaText?: string;
  backgroundGradient?: string;
  publishedBy?: string;
}

export interface Coupon {
  id: string;
  code: string;
  discountType: 'percent' | 'flat';
  value: number;
  maxUses: number;
  usedCount: number;
  expiresAt: number;
  isActive: boolean;
  createdAt: number;
  description?: string;
}

export interface DealerPartner {
  id: string;
  userId: string;
  businessName: string;
  ownerName: string;
  email: string;
  phone: string;
  dealerLicense?: string;
  taxId?: string;
  tier: 'Silver' | 'Gold' | 'Platinum';
  isVerified: boolean;
  status: 'active' | 'pending' | 'suspended';
  activeListingsCount: number;
  totalGmv: number;
  rating: number;
  joinedAt: number;
}

export interface ModerationReport {
  id: string;
  reporterId: string;
  reporterUsername?: string;
  targetType: 'vehicle' | 'user' | 'chat';
  targetId: string;
  targetTitle: string;
  reason: string;
  details?: string;
  status: 'pending' | 'reviewed' | 'actioned' | 'dismissed';
  createdAt: number;
  actionTaken?: string;
  reviewedBy?: string;
}

export interface AppConfig {
  commissionRatePercent: number;
  minBidIncrement: number;
  defaultLiveBidMinutes: number;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  allowDirectBuy: boolean;
  requireKycToBid: boolean;
  antiSnipingEnabled?: boolean;
  announcementText?: string;
  announcementActive?: boolean;
}

export interface AppVersionInfo {
  currentVersion: string;
  minRequiredVersion: string;
  forceUpdateEnabled: boolean;
  updateMessage: string;
  lastUpdated: number;
}

export interface DirectChatSuggestedVehicle {
  id: string;
  title: string;
  price: number;
  status: string;
  listingType?: 'auction' | 'direct' | string;
  image?: string;
  year?: number;
  make?: string;
  model?: string;
}

export interface DirectChat {
  id: string;
  participantIds: string[];
  participants: {
    [userId: string]: {
      username: string;
      fullName?: string;
      avatarUrl?: string;
    };
  };
  lastMessage?: string;
  lastMessageType?: 'text' | 'voice' | 'fund_transfer';
  lastMessageTimestamp?: number;
  lastSenderId?: string;
  unreadCount?: {
    [userId: string]: number;
  };
  linkedVehicleId?: string;
  linkedVehicleTitle?: string;
  linkedVehicleImage?: string;
  linkedVehiclePrice?: number;
  linkedVehicleStatus?: string;
  linkedVehicleListingType?: string;
  linkedSellerId?: string;
  linkedBuyerId?: string;
  linkedVehicleUpdatedAt?: number;
  unprotectedRiskAckBy?: {
    [userId: string]: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface DirectChatMessage {
  id: string;
  chatId: string;
  senderId: string;
  senderUsername: string;
  recipientId: string;
  recipientUsername?: string;
  type: 'text' | 'voice' | 'fund_transfer';
  text?: string;
  audioData?: string; // base64 data URI (audio/webm, audio/ogg, audio/mp4)
  audioDuration?: number; // duration in seconds
  transferAmount?: number;
  transferNote?: string;
  transferStatus?: 'completed' | 'failed';
  vehicleId?: string;
  suggestedVehicles?: DirectChatSuggestedVehicle[];
  timestamp: number;
  read?: boolean;
}

export type StockCategory = 'live' | 'sold' | 'upcoming' | 'manual';

export interface StockOwnerInfo {
  id?: string;
  username?: string;
  fullName?: string;
  email?: string;
  phoneNumber?: string;
  phoneVerified?: boolean;
  isVerified?: boolean;
  verificationStatus?: VerificationStatus;
  role?: UserRole;
  avatarUrl?: string;
  createdAt?: number;
}

export interface StockRecord {
  id: string; // Stock Number or Vehicle ID
  stockNumber: string; // 8-9 digit unique stock number
  vehicleId: string;
  category: StockCategory; // live, sold, upcoming, manual
  listingType: 'auction' | 'direct';
  status: VehicleStatus | string;
  
  // Complete vehicle specifications
  year: number;
  make: string;
  model: string;
  color?: string;
  bodyType?: string;
  vehicleType?: string;
  vin: string;
  odometer: number;
  primaryDamage: DamageType | string;
  secondaryDamage?: string;
  estRetailValue: number;
  currentBid: number;
  startingPrice?: number;
  buyNowPrice?: number;
  directPrice?: number;
  finalSoldPrice?: number;
  location: string;
  imageSeed?: number;
  images?: string[];
  coverImageIndex?: number;
  views?: number;
  interestedCount?: number;
  watchCount?: number;
  hasKeys?: boolean;
  engine?: string;
  transmission?: string;
  drive?: string;
  topSpeed?: string;
  mpg?: string;
  fuelType?: string;
  condition?: string;
  description?: string;
  vehicleNumber?: string;
  hasRegistrationCard?: boolean;
  rcCardUrl?: string;
  rcCardNumber?: string;
  hasIssues?: boolean;
  issueDescription?: string;
  isUnderInsurance?: boolean;
  startTime?: number;
  endTime?: number;
  listedAt?: number;
  expiresAt?: number;
  isBlacklisted?: boolean;
  winningUserId?: string;
  winningUsername?: string;
  
  // Complete owner information
  ownerId?: string;
  ownerUsername?: string;
  ownerName?: string;
  ownerPhone?: string;
  ownerPhoneVerified?: boolean;
  ownerEmail?: string;
  ownerIsVerified?: boolean;
  ownerVerificationStatus?: VerificationStatus;
  ownerAvatarUrl?: string;
  ownerRole?: UserRole;
  ownerCreatedAt?: number;
  
  // Timestamps
  createdAt: number;
  updatedAt: number;
}

export interface AiVehicleListingDraft {
  step: 'upload_photos' | 'confirm_specs' | 'select_mode' | 'set_price' | 'set_schedule' | 'ready_to_publish' | 'published';
  year?: number | string;
  make?: string;
  model?: string;
  color?: string;
  bodyType?: string;
  fuelType?: string;
  transmission?: string;
  engine?: string;
  condition?: string;
  sellingMode?: 'auction' | 'direct';
  price?: number;
  scheduleType?: 'immediate' | 'scheduled';
  scheduledTime?: string;
  images?: string[];
  vehicleId?: string;
  stockNumber?: string;
}

export interface AiChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  text?: string;
  timestamp: number;
  statusTag?: 'resolved' | 'in_progress' | 'escalated';
  ticketSuggested?: boolean;
  deleteAppealSuggested?: boolean;
  deleteAppealData?: {
    stage?: 'need_reason' | 'ready_to_submit' | 'confirmed';
    reason?: string;
    submitted?: boolean;
    appealId?: string;
  };
  vehicleListingData?: AiVehicleListingDraft;
}

export interface AiChatSession {
  id: string;
  sessionId: string;
  userEmail: string;
  userId?: string | null;
  username?: string;
  isGuest: boolean;
  messages: AiChatMessage[];
  status: 'resolved' | 'in_progress' | 'escalated' | 'ticket_created' | 'appeal_submitted';
  resolutionStatus?: 'resolved' | 'in_progress' | 'escalated' | 'ticket_created' | 'appeal_submitted';
  isEscalated?: boolean;
  summary?: string;
  problemSummary?: string;
  escalationReason?: string | null;
  ticketId?: string | null;
  deletionAppeal?: {
    id?: string;
    reason?: string;
    status?: 'pending' | 'deleted' | 'rejected';
    submittedAt?: number;
  };
  createdAt: number;
  updatedAt: number;
  lastMessage?: string;
  notes?: string;
  adminNotes?: string;
}

export interface AccountDeletionAppeal {
  id: string;
  type: 'account_deletion' | 'suspension' | 'verification';
  userId: string;
  username: string;
  email?: string;
  phone?: string;
  reason: string;
  status: 'pending' | 'deleted' | 'rejected' | 'resolved';
  source?: string;
  sessionId?: string;
  createdAt: number;
  reviewedBy?: string | null;
  reviewedAt?: number;
  resolutionNote?: string;
}

export interface DeviceTimelineEntry {
  timestamp: number;
  event: 'signup' | 'login' | 'browser_switch' | 'ip_switch' | 'heartbeat' | 'revocation';
  ip: string;
  browser: string;
  device?: string;
  os?: string;
  status: 'active' | 'revoked';
  details: string;
}

export interface DeviceSessionRecord {
  id: string;
  userId: string;
  username: string;
  email?: string;
  role?: string;
  currentIp: string;
  previousIps: string[];
  currentBrowser: string;
  previousBrowsers: string[];
  distinctBrowsersCount: number;
  distinctBrowsers: string[];
  deviceTimeline: DeviceTimelineEntry[];
  device: string;
  os: string;
  isOnline: boolean;
  lastActiveAt: number;
  loginTime: number;
  status: 'active' | 'revoked';
  ipCollisionWarning?: boolean;
  collidingAccounts?: string[];
}

export interface BannerDraft {
  id?: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  targetUrl?: string;
  position: 'hero' | 'top_bar' | 'footer' | 'popup';
  isCarousel?: boolean;
  slides?: CarouselSlide[];
  badge?: string;
  ctaText?: string;
  backgroundGradient?: string;
  status: 'draft' | 'published';
  publishedAt?: number;
}

export interface AiBrainMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  metadata?: {
    scope?: string;
    modelUsed?: string;
    reportDownloadable?: boolean;
    reportTitle?: string;
    reportData?: any;
    reportType?: 'transactions' | 'accounting' | 'sessions' | 'moderation' | 'general' | 'marketing' | 'banners';
    bannerDraft?: BannerDraft;
    uploadedImageUrl?: string;
    actionType?: 'banner_draft' | 'banner_published' | 'session_revoked' | 'report';
  };
}

export interface AiBrainSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: AiBrainMessage[];
  scope?: string;
}

export type DealStatus =
  | 'awaiting_fees'
  | 'active'
  | 'completed'
  | 'cancelled_mutual'
  | 'cancelled_buyer'
  | 'cancelled_seller'
  | 'under_review';

export type DealDisciplinaryAction =
  | 'none'
  | 'warning'
  | 'temporary_suspension'
  | 'permanent_termination';

export interface Deal {
  id: string;
  vehicleId: string;
  vehicleExists?: boolean;
  vehicleTitle?: string;
  vehicleImage?: string;
  buyerId: string;
  buyerUsername?: string;
  sellerId: string;
  sellerUsername?: string;
  participantIds: string[];
  finalPrice: number;
  fee: number;
  feePaid?: boolean;
  feePaidBy?: string | null;
  feePaidByRole?: 'buyer' | 'seller' | null;
  feePaidAt?: number;
  feeAmountPaid?: number;
  buyerFeePaid: boolean;
  sellerFeePaid: boolean;
  buyerFeePaidAt?: number;
  sellerFeePaidAt?: number;
  buyerFeeAmountPaid?: number;
  sellerFeeAmountPaid?: number;
  buyerRefunded?: boolean;
  sellerRefunded?: boolean;
  buyerRefundedAt?: number;
  sellerRefundedAt?: number;
  status: DealStatus;
  createdAt: number;
  feeDeadlineAt: number;
  updatedAt?: number;
  unprotectedRiskAckBy?: {
    [userId: string]: number;
  };
  acknowledgedContactWarningBuyer?: boolean;
  acknowledgedContactWarningBuyerAt?: number;
  acknowledgedContactWarningSeller?: boolean;
  acknowledgedContactWarningSellerAt?: number;
  contactWarningCount?: number;
  mutualCancelRequestedBy?: string | null;
  mutualCancelRequestedAt?: number | null;
  cancelInitiatedBy?: string | null;
  cancelInitiatorRole?: 'buyer' | 'seller' | null;
  cancelReason?: string;
  cancelExplanation?: string;
  cancelVehicleCondition?: string;
  cancelInitiatedAt?: number;
  counterpartyReply?: string;
  counterpartyReplyBy?: string;
  counterpartyReplyAt?: number;
  counterpartyRepliedBy?: string;
  counterpartyRepliedAt?: number;
  faultParty?: 'none' | 'buyer' | 'seller' | null;
  adminDecision?: 'approve_refund' | 'mark_buyer_at_fault' | 'mark_seller_at_fault' | null;
  adminExplanation?: string;
  adminRemarks?: string;
  disciplinaryAction?: DealDisciplinaryAction;
  adminActionTaken?: DealDisciplinaryAction;
  resolvedBy?: string;
  resolvedByUsername?: string;
  resolvedAt?: number;
  adminReviewedBy?: string;
  adminReviewedAt?: number;
  lastMessage?: string;
  lastMessageAt?: number;
}

export interface DealMessage {
  id: string;
  dealId: string;
  vehicleId: string;
  senderId: string;
  senderUsername: string;
  senderRole: 'buyer' | 'seller';
  text: string;
  timestamp: number;
  acknowledgedWarning?: boolean;
  protectedMode?: boolean;
}

export interface VehicleParticipant {
  userId: string;
  username: string;
  fullName?: string;
  avatarUrl?: string;
  highestBid: number;
  lastBidAt: number;
  bidCount: number;
  isPreBid?: boolean;
}

export interface UserParticipation {
  vehicleId: string;
  userId: string;
  highestBid: number;
  lastBidAt: number;
  bidCount: number;
  vehicleTitle?: string;
  vehicleImage?: string;
  listingType?: string;
  endTime?: number;
  status?: string;
  isPreBid?: boolean;
}

export type NotificationType =
  | 'new_bid'
  | 'bid_placed'
  | 'outbid'
  | 'highest_bidder'
  | 'auction_started'
  | 'auction_start'
  | 'auction_live'
  | 'auction_ended_sold'
  | 'auction_ended_unsold'
  | 'auction_won'
  | 'auction_lost'
  | 'new_participant'
  | 'like_saved'
  | 'new_subscriber'
  | 'follower'
  | 'new_message'
  | 'deal_fee_paid'
  | 'deal_assurance_paid'
  | 'deal_assurance_fee_due'
  | 'deal_cancel_request'
  | 'deal_mutual_cancel_request'
  | 'deal_cancelled'
  | 'deal_cancelled_mutual'
  | 'deal_under_review'
  | 'deal_reply_submitted'
  | 'deal_resolved'
  | 'deal_refund'
  | 'wallet_deposit'
  | 'fund_transfer'
  | 'profile_updated'
  | 'profile_image_updated'
  | 'verification_approved'
  | 'verification_rejected'
  | 'verification_submitted'
  | 'listing_approved'
  | 'listing_rejected'
  | 'vehicle_listed'
  | 'vehicle_blacklisted'
  | 'direct_sale_listed'
  | 'upcoming_bid'
  | 'priority_shifted'
  | 'admin_announcement'
  | 'announcement'
  | 'promo'
  | 'alert'
  | 'system'
  | 'account_deletion_appeal'
  | 'toast';

export interface AppNotification {
  id: string;
  userId: string;
  type: NotificationType | string;
  title: string;
  message: string;
  createdAt: number;
  expiresAt?: number;
  read: boolean;
  readAt?: number;
  seen?: boolean;
  seenAt?: number;
  link?: string;
  actorId?: string;
  actorUsername?: string;
  actorAvatar?: string;
  vehicleId?: string;
  vehicleTitle?: string;
  vehicleImage?: string;
  dealId?: string;
  amount?: number;
  count?: number;
  severity?: 'info' | 'success' | 'warning' | 'error';
  broadcast?: boolean;
}

