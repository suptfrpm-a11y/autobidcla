import React, { useState, useEffect, useRef } from 'react';
import { User } from '../types';
import {
  auth,
  db,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  limit,
  getDocs,
  runTransaction,
  onSnapshot,
  addDoc,
  signInWithEmailAndPassword,
  safeSignInWithPopup,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from '../firebase';
import { IdentityVerificationModal } from './IdentityVerificationModal';
import { WalletView } from './WalletView';
import { UserTicketsView } from './UserTicketsView';
import { sanitizeInstagramUsername, validateInstagramUsername } from '../utils/username';
import { HomeInfoPages, InfoSectionType } from './HomeInfoPages';
import { authFetch } from '../utils/apiClient';
import { generateRandomTicketId } from '../utils/ticketHelpers';
import { compressImage } from '../utils/imageCompression';
import { uploadDataUrlToStorage } from '../utils/storageUpload';
import { Camera, Image as ImageIcon, Loader2, Trash2 } from 'lucide-react';
import {
  DEFAULT_TEXT_SIZE_PX,
  MIN_TEXT_SIZE_PX,
  MAX_TEXT_SIZE_PX,
  TEXT_SIZE_PRESETS,
  SavedAccountEntry,
  ThemeMode,
  applyTextSizePx,
  applyTheme,
  getOrCreateDeviceId,
  getSavedAccounts,
  getSavedTextSizePx,
  getSavedTheme,
  removeSavedAccount,
  saveOrUpdateSavedAccount,
} from '../utils/accountManager';

interface SettingsProps {
  onNavigate: (page: string) => void;
  onLogout: () => void;
  currentUser?: User | null;
  currentLanguage: string;
  setLanguage: (lang: string) => void;
  t: any;
  initialSection?: SettingsSection;
  initialInfoTab?: InfoSectionType;
  onJoinAuction?: () => void;
  onTodaysAuctions?: () => void;
  onAuctionCalendar?: () => void;
  onUpdateCurrentUser?: (updated: Partial<User>) => void;
  textSizePx?: number;
  setTextSizePx?: (px: number) => void;
  themeMode?: ThemeMode;
  setThemeMode?: (mode: ThemeMode) => void;
  onAccountSwitched?: () => void;
  onOpenAiAgent?: () => void;
}

import { PALETTE_LIST, getPaletteId, setPaletteId } from '../utils/palette';

const PalettePicker: React.FC = () => {
  const [selected, setSelected] = React.useState<string>(getPaletteId());
  const choose = (id: string) => { setPaletteId(id); setSelected(id); };
  return (
    <div className="px-6 py-4 bg-white/60 border-b border-gray-100">
      <span className="block font-semibold text-gray-800 text-sm sm:text-base mb-1">Theme Colors</span>
      <p className="text-xs text-gray-500 mb-3">Pick a colour palette for the whole app. It works with both Light and Dark mode.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {PALETTE_LIST.map((p, idx) => {
          const active = selected === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => choose(p.id)}
              aria-pressed={active}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border text-start transition-colors cursor-pointer ${
                active ? 'border-red-500 bg-red-50/80' : 'border-gray-200 bg-white hover:bg-gray-50'
              }`}
            >
              <span className="flex shrink-0 rounded-lg overflow-hidden ring-1 ring-black/10">
                <span className="w-7 h-9" style={{ backgroundColor: p.base }} />
                <span className="w-7 h-9" style={{ backgroundColor: p.accent }} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs sm:text-sm font-semibold text-gray-800 truncate">{idx + 1}. {p.baseName} + {p.accentName}</span>
                <span className="block text-[11px] text-gray-500 tabular-nums">{p.base} · {p.accent}</span>
              </span>
              {active && (
                <svg className="w-4 h-4 text-red-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

type SettingsSection = 
  | 'MENU' 
  | 'EDIT_PROFILE'
  | 'WALLET'
  | 'BLOCKED_USERS' 
  | 'LANGUAGES' 
  | 'TEXT_SIZE'
  | 'VERIFY' 
  | 'AI_ASSISTANT' 
  | 'RAISE_TICKET' 
  | 'VIEW_TICKETS' 
  | 'CONTACT_SUPPORT' 
  | 'CHANGE_PASSWORD' 
  | 'DEVICES'
  | 'ACCOUNT'
  | 'PLATFORM_SERVICES'
  | 'PROMOTIONS'
  | 'DONATE'
  | 'LEGAL_AGREEMENT'
  | 'TERMS_CONDITIONS'
  | 'PRIVACY_POLICY'
  | 'COOKIE_POLICY'
  | 'HELP_CENTRE'
  | 'FAQS'
  | 'HELP_GUIDES'
  | 'CONTACT_US'
  | 'INFO_HUB';

// --- Helper Components ---

const SectionHeader: React.FC<{ title: string; icon: React.ReactNode }> = ({ title, icon }) => (
  <div className="flex items-center gap-2 px-4 py-3 text-sm font-bold text-gray-500 uppercase tracking-wider mt-4">
    {icon}
    {title}
  </div>
);

const MenuItem: React.FC<{ 
  label: string; 
  onClick?: () => void; 
  isDestructive?: boolean;
  rightElement?: React.ReactNode;
}> = ({ label, onClick, isDestructive, rightElement }) => (
  <div 
    onClick={onClick}
    className={`flex items-center justify-between px-6 py-4 bg-white/60 hover:bg-white/80 border-b border-gray-100 last:border-0 cursor-pointer transition-colors ${isDestructive ? 'text-rose-600 font-semibold' : 'text-gray-800'}`}
  >
    <span className="font-medium text-sm sm:text-base">{label}</span>
    {rightElement || (
      <svg className="w-5 h-5 text-gray-400 rtl:rotate-180 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
      </svg>
    )}
  </div>
);

const SubViewHeader: React.FC<{ title: string; onBack: () => void }> = ({ title, onBack }) => (
    <div className="flex items-center mb-6">
       <button 
            onClick={onBack}
            className="p-2 -ms-2 rounded-full hover:bg-gray-200 transition-colors me-2 text-gray-600 cursor-pointer"
        >
            <svg className="w-6 h-6 rtl:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" /></svg>
        </button>
        <h2 className="text-xl font-bold text-gray-900">{title}</h2>
    </div>
);

// --- Isolated Settings Menu Component ---

interface SettingsMenuProps {
  t: any;
  currentUser?: User | null;
  currentLanguage: string;
  textSizePx: number;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  isGoogleSignIn: boolean;
  isPrivate: boolean;
  isSavingPrivacy: boolean;
  onPrivacyChange: (val: boolean) => void;
  setActiveSection: (section: SettingsSection) => void;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  setShowDownloadConfirm: (val: boolean) => void;
  onOpenAddAccount: () => void;
  onOpenSwitchAccount: () => void;
  savedAccountsCount: number;
  blockedCount: number;
}

const SettingsMenu: React.FC<SettingsMenuProps> = ({ 
  t,
  currentUser,
  currentLanguage,
  textSizePx,
  themeMode,
  onThemeChange,
  isGoogleSignIn,
  isPrivate,
  isSavingPrivacy,
  onPrivacyChange,
  setActiveSection,
  onNavigate,
  onLogout,
  setShowDownloadConfirm,
  onOpenAddAccount,
  onOpenSwitchAccount,
  savedAccountsCount,
  blockedCount,
}) => {
  const isDefaultSize = textSizePx === DEFAULT_TEXT_SIZE_PX;
  const sizeBadge = isDefaultSize
    ? (t.textSizeDefault || 'Default (Normal)')
    : `${Math.round((textSizePx / DEFAULT_TEXT_SIZE_PX) * 100)}% (${textSizePx}px)`;

  return (
    <>
      <div className="flex items-center mb-6">
          <button 
              onClick={() => onNavigate('profile')}
              className="p-2 rounded-full hover:bg-gray-200 transition-colors me-2 text-gray-600 cursor-pointer"
          >
              <svg className="w-6 h-6 rtl:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" /></svg>
          </button>
          <h1 className="text-2xl font-bold text-gray-900">{t.settingsTitle || t.settings || 'Settings'}</h1>
      </div>

      <div className="glass-panel rounded-[2rem] overflow-hidden shadow-sm">
          {/* Account Details */}
          <SectionHeader 
              title={t.accountDetails || 'Account Details'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>} 
          />
          <div className="flex flex-col">
              <div className="px-6 py-4 bg-white/60 border-b border-gray-100">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="block font-semibold text-gray-800 text-sm sm:text-base">
                      {t.privateAccount || 'Account Visibility (Private Account)'}
                    </span>
                    {isSavingPrivacy && (
                      <span className="text-[11px] font-semibold text-gray-400">Saving...</span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mb-3">
                    {t.privateAccountDesc || 'Choose whether your profile listings and activity are private to subscribers or visible to everyone.'}
                  </p>
                  <div className="flex flex-wrap gap-3">
                      <label className={`flex items-center gap-2 cursor-pointer px-3 py-2 rounded-xl border text-sm transition-colors ${isPrivate ? 'border-red-500 bg-red-50/70 text-red-700 font-semibold' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}>
                          <input 
                              type="radio" 
                              name="privacy" 
                              checked={isPrivate} 
                              onChange={() => onPrivacyChange(true)}
                              className="w-4 h-4 text-red-600 focus:ring-red-500"
                          />
                          <span>{t.onPrivate || 'On (Private Account)'}</span>
                      </label>
                      <label className={`flex items-center gap-2 cursor-pointer px-3 py-2 rounded-xl border text-sm transition-colors ${!isPrivate ? 'border-red-500 bg-red-50/70 text-red-700 font-semibold' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'}`}>
                          <input 
                              type="radio" 
                              name="privacy" 
                              checked={!isPrivate} 
                              onChange={() => onPrivacyChange(false)}
                              className="w-4 h-4 text-red-600 focus:ring-red-500"
                          />
                          <span>{t.offPublic || 'Off (Public Account)'}</span>
                      </label>
                  </div>
              </div>
              <MenuItem label={t.editProfile || 'Edit Profile'} onClick={() => setActiveSection('EDIT_PROFILE')} />
              <MenuItem label={t.myWallet || 'My Wallet'} onClick={() => onNavigate('wallet')} rightElement={<span className="text-green-600 font-bold text-sm bg-green-50 px-2 py-1 rounded-full me-2">₹{(currentUser?.deposits || 0).toLocaleString()}</span>} />
          </div>

          <SectionHeader 
              title={t.servicesContributions || 'Services & Contributions'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>} 
          />
          <div className="bg-white/40">
              <MenuItem 
                label="Available Platform Services & Utilities" 
                onClick={() => setActiveSection('PLATFORM_SERVICES')} 
                rightElement={currentUser?.hasStockInsightsAccess ? (
                  <span className="text-[11px] bg-emerald-50 text-emerald-700 font-bold px-2 py-0.5 rounded-full">Stock Active</span>
                ) : (
                  <span className="text-[11px] bg-amber-50 text-amber-700 font-bold px-2 py-0.5 rounded-full">Stock Insights ₹1,999</span>
                )}
              />
              <MenuItem label="Promotions & Advertising" onClick={() => setActiveSection('PROMOTIONS')} />
              <MenuItem label="Make a Donation" onClick={() => setActiveSection('DONATE')} />
          </div>

          <SectionHeader 
              title={t.preferencesSafety || 'Preferences & Safety'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>} 
          />
          <div className="bg-white/40">
              <div className="px-6 py-4 bg-white/60 border-b border-gray-100">
                  <span className="block font-semibold text-gray-800 text-sm sm:text-base mb-1">
                    {t.appearance || 'Appearance'}
                  </span>
                  <p className="text-xs text-gray-500 mb-3">
                    {t.appearanceDesc || 'Switch between Light Mode and Dark Mode across the app.'}
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => onThemeChange('light')}
                      aria-pressed={themeMode === 'light'}
                      className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        themeMode === 'light'
                          ? 'border-red-500 bg-red-50/80 text-red-700'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                      </svg>
                      <span>{t.lightMode || 'Light Mode'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onThemeChange('dark')}
                      aria-pressed={themeMode === 'dark'}
                      className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        themeMode === 'dark'
                          ? 'border-red-500 bg-red-50/80 text-red-700'
                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                      </svg>
                      <span>{t.darkMode || 'Dark Mode'}</span>
                    </button>
                  </div>
              </div>
              <MenuItem 
                label={t.blockedUsers || 'Blocked Users'} 
                onClick={() => setActiveSection('BLOCKED_USERS')} 
                rightElement={<span className="text-gray-500 text-xs font-semibold me-2">{blockedCount}</span>}
              />
              <PalettePicker />
              <MenuItem 
                label={t.testSizeAdjustment || 'Test Size Adjustment'} 
                onClick={() => setActiveSection('TEXT_SIZE')} 
                rightElement={<span className="text-gray-500 text-xs font-semibold me-2">{sizeBadge}</span>}
              />
              <MenuItem 
                label={t.languages || 'Languages'} 
                onClick={() => setActiveSection('LANGUAGES')} 
                rightElement={<span className="text-gray-500 text-sm me-2">{currentLanguage}</span>} 
              />
              <MenuItem 
                label={t.verifyAccount || 'Verify Account'} 
                onClick={() => setActiveSection('VERIFY')} 
                rightElement={currentUser?.isVerified ? <span className="text-blue-500 font-bold text-xs bg-blue-50 px-2 py-1 rounded-full">Verified</span> : <span className="text-gray-400 text-xs">Not Verified</span>} 
              />
          </div>

          {/* Help and Support */}
          <SectionHeader 
              title={t.helpSupport || 'Help & Support'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18.364 5.636l-3.536 3.536m0 5.656l3.536 3.536M9.172 9.172L5.636 5.636m3.536 9.192l-3.536 3.536M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-5 0a4 4 0 11-8 0 4 4 0 018 0z" /></svg>} 
          />
          <div className="flex flex-col">
              <MenuItem label="Auksion Help Centre" onClick={() => setActiveSection('HELP_CENTRE')} rightElement={<span className="text-gray-400 text-xs">Knowledge Base</span>} />
              <MenuItem label="Frequently Asked Questions (FAQ's)" onClick={() => setActiveSection('FAQS')} />
              <MenuItem label="Help & Bidding Guides" onClick={() => setActiveSection('HELP_GUIDES')} />
              <MenuItem label="Contact Auksion Support" onClick={() => setActiveSection('CONTACT_US')} rightElement={<span className="text-red-600 text-xs font-bold bg-red-50 px-2 py-0.5 rounded-full">24/7 Support</span>} />
              <MenuItem label={t.aiAssistant || 'AI Assistant'} onClick={() => setActiveSection('AI_ASSISTANT')} />
              <MenuItem label={t.raiseTicket || 'Raise Ticket'} onClick={() => setActiveSection('RAISE_TICKET')} />
              <MenuItem label={t.viewTickets || 'View Tickets'} onClick={() => setActiveSection('VIEW_TICKETS')} />
              <MenuItem label={t.contactSupport || 'Contact Support'} onClick={() => setActiveSection('CONTACT_SUPPORT')} />
          </div>

          {/* Legal Agreement & Policies */}
          <SectionHeader 
              title={t.legalPolicies || 'Legal Agreement & Policies'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>} 
          />
          <div className="flex flex-col">
              <MenuItem 
                label="Legal Agreement & Terms of Service" 
                onClick={() => setActiveSection('LEGAL_AGREEMENT')} 
                rightElement={<span className="text-xs bg-red-50 text-red-600 font-bold px-2 py-0.5 rounded-full">Binding Rules</span>}
              />
              <MenuItem 
                label="Privacy Policy & Security" 
                onClick={() => setActiveSection('PRIVACY_POLICY')} 
                rightElement={<span className="text-xs bg-blue-50 text-blue-600 font-bold px-2 py-0.5 rounded-full">Data Rights</span>}
              />
              <MenuItem 
                label="Cookie Policy & Auto-Recovery" 
                onClick={() => setActiveSection('COOKIE_POLICY')} 
                rightElement={<span className="text-xs bg-amber-50 text-amber-700 font-bold px-2 py-0.5 rounded-full">Cookies & Session</span>}
              />
              <MenuItem 
                label="Resource, Support & Legal Hub" 
                onClick={() => setActiveSection('INFO_HUB')} 
                rightElement={<span className="text-gray-400 text-xs">All Sections</span>}
              />
          </div>

          {/* Credentials & Data */}
          <SectionHeader 
              title={t.credentialsData || 'Credentials & Data'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>} 
          />
          <div className="flex flex-col">
              <MenuItem label={t.accountInfo || 'Account'} onClick={() => setActiveSection('ACCOUNT')} />
              {!isGoogleSignIn && (
                <MenuItem label={t.changePassword || 'Change Password'} onClick={() => setActiveSection('CHANGE_PASSWORD')} />
              )}
              <MenuItem label={t.loginDevices || 'Login Devices'} onClick={() => setActiveSection('DEVICES')} />
              
              <MenuItem 
                  label={t.downloadData || 'Download Data'} 
                  onClick={() => setShowDownloadConfirm(true)}
                  rightElement={<svg className="w-5 h-5 text-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>}
              />
          </div>

          {/* Login Actions */}
          <SectionHeader 
              title={t.loginSection || 'Login & Accounts'} 
              icon={<svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" /></svg>} 
          />
          <div className="flex flex-col">
              <MenuItem label={t.addAccount || 'Add Account'} onClick={onOpenAddAccount} />
              <MenuItem 
                label={t.switchAccount || 'Switch Account'} 
                onClick={onOpenSwitchAccount} 
                rightElement={
                  <span className="text-xs text-gray-500 font-semibold me-2">
                    {savedAccountsCount} saved
                  </span>
                }
              />
              <div className="border-t border-gray-100">
                  <MenuItem 
                      label={t.logOut || 'Log Out'} 
                      isDestructive 
                      onClick={onLogout}
                      rightElement={<svg className="w-5 h-5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" /></svg>}
                  />
              </div>
          </div>
      </div>

      <div className="mt-8 text-center">
          <p className="text-xs text-gray-400 font-medium">Auksion AI v1.0.7</p>
          <p className="text-gray-300 text-[10px] mt-1">© 2026 Auksion Inc.</p>
      </div>
    </>
  );
};

// --- Main Settings Component ---

export const Settings: React.FC<SettingsProps> = ({ 
  onNavigate, 
  onLogout, 
  currentUser, 
  currentLanguage, 
  setLanguage, 
  t, 
  initialSection,
  initialInfoTab,
  onJoinAuction,
  onTodaysAuctions,
  onAuctionCalendar,
  onUpdateCurrentUser,
  textSizePx: propTextSizePx,
  setTextSizePx: propSetTextSizePx,
  themeMode: propThemeMode,
  setThemeMode: propSetThemeMode,
  onAccountSwitched,
  onOpenAiAgent,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection || 'MENU');

  useEffect(() => {
     if (initialSection) {
         setActiveSection(initialSection);
     } else {
         setActiveSection('MENU');
     }
  }, [initialSection]);
  
  // -- State for Account Details & live private user state --
  const [liveUser, setLiveUser] = useState<User | null>(currentUser || null);
  const [isPrivate, setIsPrivate] = useState<boolean>(Boolean(currentUser?.isPrivate));
  const [isSavingPrivacy, setIsSavingPrivacy] = useState(false);

  // Word Magnifier ("Test Size Adjustment") state
  const [localTextSizePx, setLocalTextSizePx] = useState<number>(() => getSavedTextSizePx());
  const effectiveTextSizePx = typeof propTextSizePx === 'number' ? propTextSizePx : localTextSizePx;
  const handleTextSizeChange = (nextPx: number) => {
    const applied = applyTextSizePx(nextPx);
    setLocalTextSizePx(applied);
    propSetTextSizePx?.(applied);
  };

  // Appearance (Light / Dark mode) state
  const [localThemeMode, setLocalThemeMode] = useState<ThemeMode>(() => getSavedTheme());
  const effectiveThemeMode: ThemeMode = propThemeMode || localThemeMode;
  const handleThemeChange = (nextTheme: ThemeMode) => {
    const applied = applyTheme(nextTheme);
    setLocalThemeMode(applied);
    propSetThemeMode?.(applied);
    showNotice(
      applied === 'dark'
        ? (t.darkMode || 'Dark Mode')
        : (t.lightMode || 'Light Mode'),
      'success'
    );
  };

  // Detect Google Sign-In so Change Password is hidden for OAuth-only Google accounts
  const [isGoogleSignIn, setIsGoogleSignIn] = useState<boolean>(() => {
    const fbUser = auth.currentUser;
    const pids = (fbUser?.providerData || []).map((p) => p?.providerId).filter(Boolean);
    return pids.includes('google.com') && !pids.includes('password');
  });

  useEffect(() => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      setIsGoogleSignIn(false);
      return;
    }
    const pids = (fbUser.providerData || []).map((p) => p?.providerId).filter(Boolean);
    const providerFallback = pids.includes('google.com') && !pids.includes('password');
    setIsGoogleSignIn(providerFallback);
    let cancelled = false;
    fbUser.getIdTokenResult().then((tokenResult) => {
      if (cancelled) return;
      const signInProv = tokenResult?.signInProvider;
      if (signInProv === 'google.com') {
        setIsGoogleSignIn(true);
      } else if (signInProv === 'password') {
        setIsGoogleSignIn(false);
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [liveUser?.id, currentUser?.id]);

  useEffect(() => {
    if (isGoogleSignIn && activeSection === 'CHANGE_PASSWORD') {
      setActiveSection('MENU');
    }
  }, [isGoogleSignIn, activeSection]);

  // Real blocked users resolved from user_private.blockedUserIds + users/{uid}
  const [blockedUsers, setBlockedUsers] = useState<Array<{ id: string; username: string; fullName: string; avatarUrl: string }>>([]);
  const [loadingBlockedUsers, setLoadingBlockedUsers] = useState(false);

  // Real logged-in devices from /api/sessions/my-devices
  const [loggedDevices, setLoggedDevices] = useState<Array<{
    deviceId: string;
    device: string;
    browser: string;
    os: string;
    ip: string;
    country: string;
    state: string;
    loginTime: number;
    lastActiveAt: number;
    isCurrent: boolean;
  }>>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [loggingOutDeviceId, setLoggingOutDeviceId] = useState<string | null>(null);

  // Real Add Account & Switch Account modals
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountEntry[]>(() => getSavedAccounts());
  const [showAddAccountModal, setShowAddAccountModal] = useState(false);
  const [showSwitchAccountModal, setShowSwitchAccountModal] = useState(false);
  const [addEmail, setAddEmail] = useState('');
  const [addPassword, setAddPassword] = useState('');
  const [addAccountLoading, setAddAccountLoading] = useState(false);
  const [addAccountError, setAddAccountError] = useState<string | null>(null);

  const [switchTargetAcc, setSwitchTargetAcc] = useState<SavedAccountEntry | null>(null);
  const [switchPassword, setSwitchPassword] = useState('');
  const [switchLoadingUid, setSwitchLoadingUid] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Non-blocking status toast inside Settings
  const [settingsNotice, setSettingsNotice] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const showNotice = (message: string, type: 'success' | 'error' = 'success') => {
    setSettingsNotice({ message, type });
  };
  useEffect(() => {
    if (!settingsNotice) return;
    const timer = setTimeout(() => setSettingsNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [settingsNotice]);

  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [showDownloadConfirm, setShowDownloadConfirm] = useState(false);

  // Sync live merged users/{uid} + user_private/{uid} so balance and suspension/deleted/revoked flags always reflect user_private
  useEffect(() => {
    setLiveUser(currentUser || null);
    if (!currentUser?.id) return;

    let pubData: Record<string, any> = {};
    let privData: Record<string, any> = {};
    const syncEffectiveUser = () => {
      const {
        role: _privRole,
        isVerified: _privIsVerified,
        verificationStatus: _privVerificationStatus,
        hasStockInsightsAccess: _privHasStockInsightsAccess,
        stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
        ...safePrivData
      } = privData || {};
      setLiveUser({ ...currentUser, ...pubData, ...safePrivData, id: currentUser.id } as User);
    };

    const unsubPub = onSnapshot(doc(db, 'users', currentUser.id), (snap) => {
      pubData = snap.exists() ? (snap.data() || {}) : {};
      syncEffectiveUser();
    }, () => {});

    const unsubPriv = onSnapshot(doc(db, 'user_private', currentUser.id), (snap) => {
      privData = snap.exists() ? (snap.data() || {}) : {};
      syncEffectiveUser();
    }, () => {});

    return () => {
      unsubPub();
      unsubPriv();
    };
  }, [currentUser?.id]);

  const effectiveUser = liveUser || currentUser || null;

  useEffect(() => {
    setIsPrivate(Boolean(effectiveUser?.isPrivate));
  }, [effectiveUser?.isPrivate]);

  // Keep current user saved in device account switcher registry
  useEffect(() => {
    if (!effectiveUser?.id) return;
    const fbUser = auth.currentUser;
    const providerId = fbUser?.providerData?.[0]?.providerId || 'password';
    const updated = saveOrUpdateSavedAccount({
      uid: effectiveUser.id,
      email: effectiveUser.email || fbUser?.email || '',
      username: effectiveUser.username || 'user',
      fullName: effectiveUser.fullName || effectiveUser.username || 'User',
      avatarUrl: effectiveUser.avatarUrl || `https://i.pravatar.cc/150?u=${effectiveUser.id}`,
      role: effectiveUser.role,
      providerId,
      lastUsedAt: Date.now(),
    });
    setSavedAccounts(updated);
  }, [effectiveUser?.id, effectiveUser?.username, effectiveUser?.fullName, effectiveUser?.avatarUrl, effectiveUser?.email, effectiveUser?.role]);

  const blockedIdsKey = Array.isArray(effectiveUser?.blockedUserIds)
    ? effectiveUser.blockedUserIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).join(',')
    : '';

  useEffect(() => {
    const ids = blockedIdsKey ? blockedIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) {
      setBlockedUsers([]);
      setLoadingBlockedUsers(false);
      return;
    }

    let cancelled = false;
    setLoadingBlockedUsers(true);
    Promise.all(
      ids.map(async (uid) => {
        try {
          const snap = await getDoc(doc(db, 'users', uid));
          if (!snap.exists()) {
            return null;
          }
          const d = snap.data() || {};
          return {
            id: uid,
            username: d.username || 'user',
            fullName: d.fullName || d.username || 'User',
            avatarUrl: d.avatarUrl || `https://i.pravatar.cc/150?u=${uid}`,
          };
        } catch {
          return null;
        }
      })
    )
      .then((results) => {
        if (cancelled) return;
        setBlockedUsers(results.filter((r): r is { id: string; username: string; fullName: string; avatarUrl: string } => r !== null));
      })
      .finally(() => {
        if (!cancelled) setLoadingBlockedUsers(false);
      });

    return () => {
      cancelled = true;
    };
  }, [blockedIdsKey]);

  const loadRealDevices = async () => {
    if (!currentUser?.id) return;
    setDevicesLoading(true);
    setDevicesError(null);
    try {
      const deviceId = getOrCreateDeviceId();
      const res = await authFetch(`/api/sessions/my-devices?deviceId=${encodeURIComponent(deviceId)}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to load login devices');
      }
      setLoggedDevices(Array.isArray(data.devices) ? data.devices : []);
    } catch (err: any) {
      setDevicesError(err?.message || 'Unable to load active devices');
    } finally {
      setDevicesLoading(false);
    }
  };

  useEffect(() => {
    if (activeSection === 'DEVICES' && currentUser?.id) {
      void loadRealDevices();
    }
  }, [activeSection, currentUser?.id]);

  const handlePrivacyChange = async (nextPrivate: boolean) => {
    setIsPrivate(nextPrivate);
    if (!currentUser?.id) return;
    setIsSavingPrivacy(true);
    try {
      await setDoc(doc(db, 'users', currentUser.id), { isPrivate: nextPrivate }, { merge: true });
      onUpdateCurrentUser?.({ isPrivate: nextPrivate });
      showNotice(
        nextPrivate
          ? (t.onPrivate || 'On (Private Account)')
          : (t.offPublic || 'Off (Public Account)'),
        'success'
      );
    } catch (err: any) {
      setIsPrivate(!nextPrivate);
      showNotice(err?.message || 'Failed to save account visibility setting.', 'error');
    } finally {
      setIsSavingPrivacy(false);
    }
  };

  const handleUnblockUser = async (targetUid: string) => {
    if (!currentUser?.id) return;
    const prevIds = Array.isArray(effectiveUser?.blockedUserIds) ? effectiveUser.blockedUserIds : [];
    const nextIds = prevIds.filter((id) => id !== targetUid);
    try {
      await setDoc(doc(db, 'user_private', currentUser.id), { blockedUserIds: nextIds }, { merge: true });
      onUpdateCurrentUser?.({ blockedUserIds: nextIds });
      setBlockedUsers((prev) => prev.filter((u) => u.id !== targetUid));
      showNotice('User unblocked.', 'success');
    } catch (err: any) {
      showNotice(err?.message || 'Failed to unblock user.', 'error');
    }
  };

  const handleLogoutDevice = async (deviceEntry: { deviceId: string; isCurrent: boolean; browser: string }) => {
    if (deviceEntry.isCurrent) {
      onLogout();
      return;
    }
    setLoggingOutDeviceId(deviceEntry.deviceId);
    try {
      const res = await authFetch('/api/sessions/my-devices/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: deviceEntry.deviceId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to log out device');
      }
      setLoggedDevices((prev) => prev.filter((d) => d.deviceId !== deviceEntry.deviceId));
      showNotice(`Signed out ${deviceEntry.browser}.`, 'success');
    } catch (err: any) {
      showNotice(err?.message || 'Failed to sign out device.', 'error');
    } finally {
      setLoggingOutDeviceId(null);
    }
  };

  const finalizeSwitchedAuth = async (fbUser: any, providerId: string) => {
    try {
      const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
      const userDoc = userSnap.exists() ? userSnap.data() : null;
      const updated = saveOrUpdateSavedAccount({
        uid: fbUser.uid,
        email: fbUser.email || '',
        username: userDoc?.username || fbUser.displayName || fbUser.email?.split('@')[0] || 'user',
        fullName: userDoc?.fullName || fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
        avatarUrl: userDoc?.avatarUrl || fbUser.photoURL || `https://i.pravatar.cc/150?u=${fbUser.uid}`,
        role: userDoc?.role,
        providerId,
        lastUsedAt: Date.now(),
      });
      setSavedAccounts(updated);
      await authFetch('/api/sessions/device-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: getOrCreateDeviceId(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      }).catch(() => {});
    } catch {
      // Auth listener in App.tsx handles full hydration
    }
    setShowAddAccountModal(false);
    setShowSwitchAccountModal(false);
    setSwitchTargetAcc(null);
    setSwitchPassword('');
    setAddEmail('');
    setAddPassword('');
    setActiveSection('MENU');
    onAccountSwitched?.();
  };

  const handleAddEmailAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddAccountError(null);
    const emailTrimmed = addEmail.trim();
    if (!emailTrimmed || !addPassword) {
      setAddAccountError('Please enter both email and password.');
      return;
    }
    setAddAccountLoading(true);
    try {
      const cred = await signInWithEmailAndPassword(auth, emailTrimmed, addPassword);
      if (!cred.user.emailVerified) {
        setAddAccountError('Please verify your email address before adding this account.');
        setAddAccountLoading(false);
        return;
      }
      await finalizeSwitchedAuth(cred.user, 'password');
      showNotice(`Signed in as ${cred.user.email}`, 'success');
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setAddAccountError('Invalid email or password.');
      } else {
        setAddAccountError(err?.message || 'Failed to add account.');
      }
    } finally {
      setAddAccountLoading(false);
    }
  };

  const isOAuthSwitchInFlightRef = useRef(false);

  const handleAddOAuthAccount = async (providerType: 'google', loginHint?: string) => {
    if (isOAuthSwitchInFlightRef.current) return;
    isOAuthSwitchInFlightRef.current = true;
    setAddAccountError(null);
    setSwitchError(null);
    setAddAccountLoading(true);
    try {
      const cred = await safeSignInWithPopup(providerType, {
        ...(loginHint ? { loginHint } : { prompt: 'select_account' }),
      });
      await finalizeSwitchedAuth(cred.user, 'google.com');
      showNotice(`Switched to ${cred.user.email || cred.user.displayName || 'account'}.`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'OAuth sign-in cancelled or failed.';
      setAddAccountError(msg);
      setSwitchError(msg);
    } finally {
      isOAuthSwitchInFlightRef.current = false;
      setAddAccountLoading(false);
    }
  };

  const handleConfirmPasswordSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!switchTargetAcc) return;
    if (!switchPassword) {
      setSwitchError('Enter your account password to switch.');
      return;
    }
    setSwitchError(null);
    setSwitchLoadingUid(switchTargetAcc.uid);
    try {
      const cred = await signInWithEmailAndPassword(auth, switchTargetAcc.email, switchPassword);
      await finalizeSwitchedAuth(cred.user, 'password');
      showNotice(`Switched to @${switchTargetAcc.username}.`, 'success');
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
        setSwitchError('Incorrect password for this account.');
      } else {
        setSwitchError(err?.message || 'Unable to switch account.');
      }
    } finally {
      setSwitchLoadingUid(null);
    }
  };

  const isAccountRestricted = Boolean(
    effectiveUser && (
      effectiveUser.isDeleted ||
      effectiveUser.isRevoked ||
      effectiveUser.suspensionStatus === 'permanent' ||
      (
        effectiveUser.suspensionStatus === 'temporary' &&
        (!effectiveUser.suspensionUntil || Number(effectiveUser.suspensionUntil) > Date.now())
      )
    )
  );

  // UserTicketsView manages its own scoped Firestore subscriptions (tickets, support_chats, contact_inquiries).

  // -- Helpers --
  const generateUserData = () => {
    if (!currentUser) return null;
    return {
      personalInfo: {
        id: currentUser.id,
        username: currentUser.username,
        email: currentUser.email || `${currentUser.username}@autobid.com`,
        verified: currentUser.isVerified,
      },
      settings: { isPrivate, language: currentLanguage },
      exportMetaData: {
        app: "Auksion AI",
        timestamp: new Date().toISOString(),
      }
    };
  };

  const executeDownload = (format: 'json' | 'html') => {
    const data = generateUserData();
    if (!data) return;
    let content = '';
    let mimeType = '';
    let extension = '';

    if (format === 'json') {
      content = JSON.stringify(data, null, 2);
      mimeType = 'application/json';
      extension = 'json';
    } else {
      content = `
        <html>
          <head><title>Auksion Export</title></head>
          <body>
            <h1>Data Export for ${currentUser.username}</h1>
            <pre>${JSON.stringify(data, null, 2)}</pre>
          </body>
        </html>
      `;
      mimeType = 'text/html';
      extension = 'html';
    }

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `autobid_data.${extension}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShowDownloadConfirm(false);
  };

  // --- Sub-Views ---

  const EditProfileView = () => {
    const [username, setUsername] = useState(currentUser?.username || '');
    const [fullName, setFullName] = useState(currentUser?.fullName || '');
    const [bio, setBio] = useState(currentUser?.bio || '');
    const [website, setWebsite] = useState(currentUser?.website || '');
    const [avatarUrl, setAvatarUrl] = useState(currentUser?.avatarUrl || '');
    const [bannerUrl, setBannerUrl] = useState(currentUser?.bannerUrl || '');
    const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
    const [isUploadingBanner, setIsUploadingBanner] = useState(false);
    const avatarFileRef = useRef<HTMLInputElement | null>(null);
    const bannerFileRef = useRef<HTMLInputElement | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [usernameCheckState, setUsernameCheckState] = useState<'idle' | 'same' | 'checking' | 'available' | 'taken' | 'invalid'>('same');
    const [usernameCheckNote, setUsernameCheckNote] = useState<string | null>(null);

    const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file || !currentUser?.id) return;
      setError(null);
      setIsUploadingAvatar(true);
      try {
        const compressed = await compressImage(file, 512, 512, 0.78);
        const uploaded = await uploadDataUrlToStorage(compressed.url, 'avatars', currentUser.id);
        setAvatarUrl(uploaded);
        void authFetch('/api/notifications/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventType: 'profile_image_updated', detail: 'Profile picture uploaded.' })
        }).catch(() => {});
      } catch (err: any) {
        setError(err?.message || 'Unable to process profile picture.');
      } finally {
        setIsUploadingAvatar(false);
        if (avatarFileRef.current) avatarFileRef.current.value = '';
      }
    };

    const handleBannerFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file || !currentUser?.id) return;
      setError(null);
      setIsUploadingBanner(true);
      try {
        const compressed = await compressImage(file, 1280, 540, 0.76);
        const uploaded = await uploadDataUrlToStorage(compressed.url, 'profile_banners', currentUser.id);
        setBannerUrl(uploaded);
      } catch (err: any) {
        setError(err?.message || 'Unable to process profile banner.');
      } finally {
        setIsUploadingBanner(false);
        if (bannerFileRef.current) bannerFileRef.current.value = '';
      }
    };

    const currentNormalized = sanitizeInstagramUsername(currentUser?.username || '');

    useEffect(() => {
      if (!currentUser?.id) return;
      const clean = sanitizeInstagramUsername(username);
      if (!clean) {
        setUsernameCheckState('invalid');
        setUsernameCheckNote('Username cannot be blank.');
        return;
      }
      const validation = validateInstagramUsername(clean);
      if (!validation.isValid) {
        setUsernameCheckState('invalid');
        setUsernameCheckNote(validation.error || 'Invalid username.');
        return;
      }
      if (clean === currentNormalized) {
        setUsernameCheckState('same');
        setUsernameCheckNote(null);
        return;
      }

      let cancelled = false;
      setUsernameCheckState('checking');
      setUsernameCheckNote('Checking availability...');

      const timer = setTimeout(async () => {
        try {
          const res = await authFetch(`/api/auth/check-username?username=${encodeURIComponent(clean)}`);
          const data = await res.json();
          if (cancelled) return;
          if (data?.success && data.available) {
            setUsernameCheckState('available');
            setUsernameCheckNote(`@${clean} is available.`);
          } else {
            setUsernameCheckState('taken');
            setUsernameCheckNote(data?.error || `@${clean} is already taken.`);
          }
        } catch {
          try {
            const lockSnap = await getDoc(doc(db, 'usernames', clean));
            if (cancelled) return;
            if (lockSnap.exists() && lockSnap.data()?.uid !== currentUser.id) {
              setUsernameCheckState('taken');
              setUsernameCheckNote(`@${clean} is already taken.`);
            } else {
              const dupSnap = await getDocs(
                query(collection(db, 'users'), where('username', '==', clean), limit(1))
              );
              if (cancelled) return;
              if (!dupSnap.empty && dupSnap.docs[0].id !== currentUser.id) {
                setUsernameCheckState('taken');
                setUsernameCheckNote(`@${clean} is already taken.`);
              } else {
                setUsernameCheckState('available');
                setUsernameCheckNote(`@${clean} is available.`);
              }
            }
          } catch {
            if (!cancelled) {
              setUsernameCheckState('idle');
              setUsernameCheckNote(null);
            }
          }
        }
      }, 300);

      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [username, currentUser?.id, currentNormalized]);

    if (!currentUser) {
      return (
        <div className="animate-fade-in-right p-8 text-center glass-panel rounded-2xl">
          <p className="text-gray-600 font-bold mb-4">Please sign in to edit your profile.</p>
          <button onClick={() => onNavigate('auth')} className="bg-red-600 text-white font-bold px-6 py-2.5 rounded-xl cursor-pointer">
            Sign In / Register
          </button>
        </div>
      );
    }

    const handleSave = async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);

      const validation = validateInstagramUsername(username);
      if (!validation.isValid) {
        setError(validation.error || "Please enter a valid Instagram-style username.");
        return;
      }

      setLoading(true);

      const lowerNewUser = sanitizeInstagramUsername(username);
      const lowerOldUser = sanitizeInstagramUsername(currentUser.username || '');
      
      try {
        if (lowerNewUser !== lowerOldUser) {
          // Authoritative server atomic username reservation & lock transfer
          const res = await authFetch('/api/auth/register-username', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: lowerNewUser })
          });
          const data = await res.json().catch(() => ({}));
          if (res.status === 409) {
            setError(data?.error || `Username @${lowerNewUser} is already taken by another user.`);
            setUsernameCheckState('taken');
            setLoading(false);
            return;
          }
          if (!res.ok || !data?.success) {
            setError(data?.error || 'Could not update username right now. Please try again.');
            setLoading(false);
            return;
          }
          await updateDoc(doc(db, 'users', currentUser.id), {
            fullName,
            bio,
            website,
            avatarUrl,
            bannerUrl
          });
        } else {
          await updateDoc(doc(db, 'users', currentUser.id), {
            fullName,
            bio,
            website,
            avatarUrl,
            bannerUrl
          });
        }

        onUpdateCurrentUser?.({
          username: lowerNewUser,
          fullName,
          bio,
          website,
          avatarUrl,
          bannerUrl
        });
        void authFetch('/api/notifications/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventType: 'profile_updated', detail: 'Your profile details were updated.' })
        }).catch(() => {});
        showNotice("Profile updated successfully!", 'success');
        setActiveSection('MENU');
      } catch (err: any) {
        if (err?.message === 'USERNAME_TAKEN') {
          setError(`Username @${lowerNewUser} is already taken by another user.`);
          setUsernameCheckState('taken');
        } else {
          setError("Error updating profile: " + err.message);
        }
      } finally {
        setLoading(false);
      }
    };

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.editProfile || "Edit Profile"} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem]">
            {error && <div className="mb-4 text-rose-600 font-medium text-sm bg-rose-50 p-3 rounded-xl">{error}</div>}
            <form onSubmit={handleSave} className="space-y-4">
                <input
                  ref={bannerFileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleBannerFileChange}
                  className="hidden"
                />
                <input
                  ref={avatarFileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarFileChange}
                  className="hidden"
                />

                {/* Profile Banner & Profile Picture Preview Editor */}
                <div className="rounded-2xl border border-gray-200 overflow-hidden bg-white">
                  <div className="relative h-28 sm:h-36 bg-gradient-to-br from-slate-900 via-slate-800 to-red-950">
                    {bannerUrl ? (
                      <img
                        src={bannerUrl}
                        alt="Profile banner"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-white/70 text-xs font-medium gap-1.5">
                        <ImageIcon className="w-4 h-4" />
                        <span>No profile banner set</span>
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/15 to-transparent pointer-events-none" />
                    <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isUploadingBanner}
                        onClick={() => bannerFileRef.current?.click()}
                        className="px-2.5 py-1.5 rounded-lg bg-black/70 hover:bg-black/85 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                      >
                        {isUploadingBanner ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImageIcon className="w-3.5 h-3.5" />}
                        <span>{bannerUrl ? 'Change Banner' : 'Add Banner'}</span>
                      </button>
                      {bannerUrl && (
                        <button
                          type="button"
                          disabled={isUploadingBanner}
                          onClick={() => setBannerUrl('')}
                          title="Remove banner"
                          className="p-1.5 rounded-lg bg-black/70 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="px-4 pb-4 flex items-end justify-between gap-3 -mt-9 relative">
                    <div className="flex items-end gap-3">
                      <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-full ring-4 ring-white dark:ring-slate-900 bg-gray-100 dark:bg-slate-800 overflow-hidden shrink-0">
                        <img
                          src={avatarUrl || `https://i.pravatar.cc/150?u=${currentUser.id}`}
                          alt={username || currentUser.username}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        {isUploadingAvatar && (
                          <div className="absolute inset-0 bg-black/50 flex items-center justify-center text-white">
                            <Loader2 className="w-4 h-4 animate-spin" />
                          </div>
                        )}
                      </div>
                      <div className="pt-10 pb-0.5">
                        <p className="text-xs font-bold text-gray-900">Profile Picture &amp; Banner</p>
                        <p className="text-[11px] text-gray-500">Recommended banner 1280×540 • Square avatar</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isUploadingAvatar}
                      onClick={() => avatarFileRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-800 border border-gray-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Change Photo</span>
                    </button>
                  </div>
                </div>
                <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="block text-sm font-bold text-gray-700">Username</label>
                      <span className="text-[11px] text-gray-400 font-medium">Must be unique • Instagram format</span>
                    </div>
                    <div className="relative" dir="ltr">
                      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-sm">@</span>
                      <input 
                        type="text" 
                        required 
                        value={username} 
                        onChange={(e) => {
                          const sanitized = sanitizeInstagramUsername(e.target.value);
                          setUsername(sanitized);
                        }} 
                        className="w-full pl-9 pr-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 font-medium" 
                        placeholder="your_handle" 
                      />
                    </div>
                    {username && (
                      <p
                        className={`text-[11px] font-medium mt-1 ${
                          usernameCheckState === 'taken' || usernameCheckState === 'invalid'
                            ? 'text-red-600'
                            : usernameCheckState === 'available'
                            ? 'text-emerald-600'
                            : 'text-gray-500'
                        }`}
                      >
                        {usernameCheckNote || (
                          <>
                            Public handle: <strong className="text-gray-900">@{username}</strong>
                          </>
                        )}
                      </p>
                    )}
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Full Name</label>
                    <input type="text" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200" placeholder="Full Name" />
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Bio</label>
                    <textarea value={bio} onChange={(e) => setBio(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200" placeholder="Tell us about yourself..." />
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Website / Link</label>
                    <input type="url" value={website} onChange={(e) => setWebsite(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200" placeholder="https://..." />
                </div>
                <button
                  type="submit"
                  disabled={loading || usernameCheckState === 'taken' || usernameCheckState === 'invalid' || usernameCheckState === 'checking'}
                  className="w-full bg-red-600 text-white font-bold py-3 rounded-xl shadow-lg mt-4 disabled:opacity-50 cursor-pointer"
                >
                    {loading ? 'Saving...' : 'Save Changes'}
                </button>
            </form>
        </div>
      </div>
    );
  };

  const BlockedUsersView = () => (
    <div className="animate-fade-in-right">
      <SubViewHeader title={t.blockedUsers || 'Blocked Users'} onBack={() => setActiveSection('MENU')} />
      <div className="glass-panel rounded-2xl overflow-hidden">
        {loadingBlockedUsers ? (
          <div className="p-8 text-center text-gray-500 text-sm">Loading blocked accounts...</div>
        ) : blockedUsers.length === 0 ? (
          <div className="p-8 text-center text-gray-500 space-y-1">
            <p className="font-semibold text-gray-700">No blocked users</p>
            <p className="text-xs text-gray-400">
              When you block a user from their profile, they will appear here.
            </p>
          </div>
        ) : (
          blockedUsers.map(user => (
            <div key={user.id} className="flex items-center justify-between p-4 border-b border-gray-100 last:border-0 gap-3">
               <div className="flex items-center gap-3 min-w-0">
                 <img
                   src={user.avatarUrl}
                   alt={user.username}
                   className="w-10 h-10 rounded-full object-cover border border-gray-200 shrink-0"
                 />
                 <div className="min-w-0">
                   <p className="font-semibold text-gray-900 text-sm truncate">@{user.username}</p>
                   <p className="text-xs text-gray-500 truncate">{user.fullName}</p>
                 </div>
               </div>
               <button 
                 type="button"
                 onClick={() => handleUnblockUser(user.id)}
                 className="text-xs bg-gray-100 hover:bg-red-50 text-gray-700 hover:text-red-600 font-semibold px-3.5 py-1.5 rounded-full transition-colors cursor-pointer shrink-0"
               >
                 {t.unblockUser || 'Unblock'}
               </button>
            </div>
          ))
        )}
      </div>
    </div>
  );

  const TextSizeView = () => {
    const isDefault = effectiveTextSizePx === DEFAULT_TEXT_SIZE_PX;
    const scalePercent = Math.round((effectiveTextSizePx / DEFAULT_TEXT_SIZE_PX) * 100);

    return (
      <div className="animate-fade-in-right space-y-4">
        <SubViewHeader title={t.testSizeAdjustment || 'Test Size Adjustment'} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel rounded-[2rem] p-6 space-y-6">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <h3 className="text-lg font-bold text-gray-900">Word Magnifier</h3>
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-red-50 text-red-700 border border-red-200">
                {isDefault ? (t.textSizeDefault || 'Default (Normal)') : `${scalePercent}% (${effectiveTextSizePx}px)`}
              </span>
            </div>
            <p className="text-xs text-gray-500">
              {t.wordMagnifierDesc || 'Adjust the size of words and interface text across the entire app. Select Default (Normal) to keep standard sizing.'}
            </p>
          </div>

          {/* Preset Size Buttons */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">
              Quick Size Presets
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TEXT_SIZE_PRESETS.map((preset) => {
                const active = effectiveTextSizePx === preset.px;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleTextSizeChange(preset.px)}
                    className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'bg-red-600 text-white border-red-600 shadow-sm'
                        : 'bg-white text-gray-800 border-gray-200 hover:border-red-300 hover:bg-red-50/40'
                    }`}
                  >
                    <div className="text-xs font-bold">{preset.label}</div>
                    <div className={`text-[11px] ${active ? 'text-red-100' : 'text-gray-400'}`}>
                      {preset.percent}% • {preset.px}px
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fine-Grain Slider */}
          <div>
            <div className="flex items-center justify-between text-xs font-bold text-gray-700 mb-2">
              <span>Fine Adjustment</span>
              <span>{effectiveTextSizePx}px ({scalePercent}%)</span>
            </div>
            <input
              type="range"
              min={MIN_TEXT_SIZE_PX}
              max={MAX_TEXT_SIZE_PX}
              step={1}
              value={effectiveTextSizePx}
              onChange={(e) => handleTextSizeChange(Number(e.target.value))}
              className="w-full accent-red-600 cursor-pointer"
              aria-label="Test Size Adjustment slider"
            />
            <div className="flex justify-between text-[11px] text-gray-400 mt-1">
              <span>Micro ({MIN_TEXT_SIZE_PX}px)</span>
              <span>Normal ({DEFAULT_TEXT_SIZE_PX}px)</span>
              <span>Larger ({MAX_TEXT_SIZE_PX}px)</span>
            </div>
          </div>

          {/* Live Preview */}
          <div className="bg-white border border-gray-200 rounded-2xl p-4 space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400">Live Preview</span>
            <h4 className="text-base font-bold text-gray-900">2024 Porsche 911 GT3 RS</h4>
            <p className="text-sm text-gray-600">
              Current Bid: ₹1,85,00,000 • Words and menus scale immediately across the app.
            </p>
          </div>

          {!isDefault && (
            <button
              type="button"
              onClick={() => handleTextSizeChange(DEFAULT_TEXT_SIZE_PX)}
              className="w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold text-xs rounded-xl transition-colors cursor-pointer"
            >
              Reset to {t.textSizeDefault || 'Default (Normal)'}
            </button>
          )}
        </div>
      </div>
    );
  };

  const LanguageView = () => {
    const langs = ['English (US)', 'Español', 'Français', 'Deutsch', 'Hindi', 'Marathi', 'Sanskrit', 'Arabic', 'Urdu', 'Telugu', 'Malayalam', 'Tamil', 'Gujarati', 'Punjabi', 'Odia', 'Kannada', '日本語'];
    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.languages || 'Languages'} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel rounded-2xl overflow-hidden">
          {langs.map(lang => (
            <div 
              key={lang} 
              onClick={() => {
                setLanguage(lang);
                showNotice(`${t.language || 'Language'}: ${lang}`, 'success');
                setActiveSection('MENU');
              }}
              className="flex items-center justify-between p-4 border-b border-gray-100 last:border-0 cursor-pointer hover:bg-white/50"
            >
              <span className="font-medium text-gray-800">{lang}</span>
              {currentLanguage === lang && <span className="text-red-600 font-bold">✓</span>}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const VerifyView = () => {
    if (!currentUser) {
      return (
        <div className="animate-fade-in-right p-8 text-center glass-panel rounded-2xl">
          <p className="text-gray-600 font-bold mb-4">Please sign in to verify your account identity.</p>
          <button onClick={() => onNavigate('auth')} className="bg-red-600 text-white font-bold px-6 py-2.5 rounded-xl cursor-pointer">
            Sign In / Register
          </button>
        </div>
      );
    }

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.verifyAccount} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel rounded-[2rem] p-6 text-center">
           <div className={`w-20 h-20 ${currentUser?.isVerified ? 'bg-emerald-50 text-emerald-600' : currentUser?.verificationStatus === 'pending' ? 'bg-amber-50 text-amber-600' : 'bg-blue-50 text-blue-600'} rounded-full flex items-center justify-center mx-auto mb-4 text-3xl shadow-sm`}>
              {currentUser?.isVerified ? '🛡️' : currentUser?.verificationStatus === 'pending' ? '⏳' : '🪪'}
           </div>
           <h3 className="text-xl font-bold text-gray-900 mb-2">
              {currentUser?.isVerified ? 'Account Verified' : currentUser?.verificationStatus === 'pending' ? 'Verification In Review' : 'Verify Your Identity'}
           </h3>
           <p className="text-gray-500 text-sm mb-6 max-w-md mx-auto leading-relaxed">
             {currentUser?.isVerified 
              ? 'Your account has been authenticated using your PAN / National ID. You have full access to bid on all vehicles, list and sell your cars, and participate in auction events.'
              : currentUser?.verificationStatus === 'pending'
              ? 'Your identity documents have been submitted to our verification team and admin for review. You will be authorized once verified.'
              : 'Auksion requires PAN Card or National ID verification for platform security. Only verified accounts are authorized to bid, sell vehicles, and participate in auction events.'}
         </p>
         
         {currentUser?.isVerified ? (
            <div className="inline-flex items-center gap-2 bg-emerald-100 text-emerald-800 px-6 py-3 rounded-2xl font-bold text-sm shadow-sm">
              <svg className="w-5 h-5 text-emerald-600" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" /></svg>
              <span>Verified Account — Authorized for Bidding & Selling</span>
            </div>
         ) : currentUser?.verificationStatus === 'pending' ? (
            <div className="space-y-3">
              <div className="inline-flex items-center gap-2 bg-amber-100 text-amber-800 px-6 py-3 rounded-2xl font-bold text-sm">
                <span>⏳</span>
                <span>Verification Request Pending Admin Review</span>
              </div>
              <div>
                <button
                  onClick={() => setShowVerifyModal(true)}
                  className="text-xs text-amber-800 underline hover:text-amber-900 font-semibold"
                >
                  View / Re-submit Details
                </button>
              </div>
            </div>
         ) : (
            <button 
              onClick={() => setShowVerifyModal(true)}
              className="w-full max-w-sm mx-auto bg-gradient-to-r from-red-600 to-amber-600 hover:from-red-700 hover:to-amber-700 text-white font-bold py-3.5 px-6 rounded-2xl transition-all shadow-lg shadow-red-500/30 flex items-center justify-center gap-2"
            >
              <span>🛡️</span>
              <span>Verify with PAN / National ID</span>
            </button>
         )}
      </div>

      {showVerifyModal && (
        <IdentityVerificationModal
          currentUser={currentUser}
          isOpen={true}
          onClose={() => setShowVerifyModal(false)}
          onVerificationSubmitted={() => {
            setShowVerifyModal(false);
            alert("Verification request submitted! Once verified by our verification team / admin, your bidding, selling, and event privileges will be active.");
          }}
        />
      )}
    </div>
    );
  };

  const AIAssistantView = () => {
    const [sessionId, setSessionId] = useState<string>(() => 'chat_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7));
    const [messages, setMessages] = useState<{ role: 'user' | 'model'; text: string; id?: string; deleteAppealData?: any }[]>([
      { role: 'model', text: "👋 Hello! I am your 24/7 Auksion AI Agent powered by Groq. I can resolve minor bidding questions, deposit/wallet concerns, KYC requirements, vehicle listings, or process account deletion appeals. How can I assist you today?" }
    ]);
    const [input, setInput] = useState('');
    const [guestEmail, setGuestEmail] = useState<string>(() => localStorage.getItem('autobid_guest_email') || '');
    const [needsEmail, setNeedsEmail] = useState<boolean>(!currentUser && !localStorage.getItem('autobid_guest_email'));
    const [emailInput, setEmailInput] = useState('');
    const [emailError, setEmailError] = useState('');
    const [loading, setLoading] = useState(false);
    const [statusBadge, setStatusBadge] = useState<string | null>(null);
    const [deletionAppealStatus, setDeletionAppealStatus] = useState<{ submitted: boolean; appealId?: string; reason?: string } | null>(null);
    const [isSubmittingAppeal, setIsSubmittingAppeal] = useState(false);

    const effectiveEmail = currentUser?.email || guestEmail;

    const handleSaveEmail = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = emailInput.trim().toLowerCase();
      if (!trimmed || !trimmed.includes('@') || !trimmed.includes('.')) {
        setEmailError('Please enter a valid email address to save and share your conversation.');
        return;
      }
      localStorage.setItem('autobid_guest_email', trimmed);
      setGuestEmail(trimmed);
      setNeedsEmail(false);
      setEmailError('');
    };

    const handleSubmitAppeal = async (appealReason?: string) => {
      if (isSubmittingAppeal || deletionAppealStatus?.submitted) return;
      if (!currentUser?.id) {
        alert("Please sign in to submit an account deletion appeal.");
        onNavigate('auth');
        return;
      }
      const finalReason = appealReason?.trim() || "User requested account deletion via AI Support";
      setIsSubmittingAppeal(true);
      try {
        const res = await authFetch('/api/ai/submit-deletion-appeal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            reason: finalReason
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to submit deletion appeal.');
        }

        const appealId = data.appealId || `appeal_del_${Date.now()}`;
        const targetUsername = currentUser.username || 'Member';
        const targetEmail = currentUser.email || effectiveEmail || 'user@autobid.com';

        setDeletionAppealStatus({ submitted: true, appealId, reason: finalReason });
        setMessages(prev => [
          ...prev,
          {
            role: 'model',
            id: 'conf_' + Date.now(),
            text: `✅ **Account Deletion Appeal Successfully Submitted to Admin Panel!**\n\n• **Appeal Reference:** \`${appealId}\`\n• **Target Account:** @${targetUsername} (${targetEmail})\n• **Reason Provided:** "${finalReason}"\n• **Status:** Pending Administrator Action (Module 13: Appeals)\n\nOur administration team has received your request and reason in the Admin Panel. An admin will review and permanently delete your account.`
          }
        ]);
      } catch (err: any) {
        alert("Error submitting deletion appeal: " + err.message);
      } finally {
        setIsSubmittingAppeal(false);
      }
    };

    const handleSend = async (customPrompt?: string) => {
      const msgToSend = (customPrompt || input).trim();
      if (!msgToSend || loading) return;
      if (!currentUser?.id) {
        setMessages(prev => [
          ...prev,
          {
            role: 'model',
            id: 'auth_req_' + Date.now(),
            text: '🔐 Please sign in to your Auksion account to chat with our AI Support Agent.'
          }
        ]);
        return;
      }

      const updatedMessages = [...messages, { role: 'user' as const, text: msgToSend, id: 'u_' + Date.now() }];
      setMessages(updatedMessages);
      setInput('');
      setLoading(true);

      try {
        const res = await authFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: updatedMessages.map(m => ({
              role: m.role === 'model' ? 'assistant' : 'user',
              content: m.text
            })),
            sessionId,
            userEmail: effectiveEmail || 'anonymous_guest@autobid.com',
            username: currentUser?.username || (effectiveEmail ? effectiveEmail.split('@')[0] : 'GuestVisitor'),
            userId: currentUser?.id,
            isGuest: !currentUser
          })
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'AI service temporarily unavailable.');
        }
        if (data.sessionId) {
          setSessionId(data.sessionId);
        }
        const replyText = data.reply || data.response || "I am here to help!";
        setMessages(prev => [...prev, {
          role: 'model',
          text: replyText,
          id: 'a_' + Date.now(),
          deleteAppealData: data.deleteAppeal
        }]);

        if (data.deleteAppeal?.stage === 'confirmed' && !deletionAppealStatus?.submitted) {
          handleSubmitAppeal(data.deleteAppeal.reason || msgToSend);
        }

        if (data.status === 'resolved') {
          setStatusBadge('✓ Minor Issue Resolved by AI');
        } else if (data.status === 'escalated') {
          setStatusBadge('⚠️ Escalated to Admin Panel');
        }
      } catch (e: any) {
        setMessages(prev => [...prev, { role: 'model', text: "Service temporarily unavailable. Please try again or check Support Tickets." }]);
      } finally {
        setLoading(false);
      }
    };

    return (
      <div className="animate-fade-in-right h-[calc(100vh-140px)] flex flex-col">
        <SubViewHeader title={t.aiAssistant || "AI Support Agent"} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel flex-1 rounded-2xl overflow-hidden flex flex-col border border-gray-200/80 shadow-md">
          {/* Header bar */}
          <div className="p-3.5 bg-gradient-to-r from-purple-900 via-indigo-900 to-gray-900 text-white flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              <span className="font-extrabold">Autonomous Support Agent</span>
              <span className="bg-white/20 text-white px-2 py-0.5 rounded-full text-[10px] font-mono">Groq Powered</span>
            </div>
            {effectiveEmail && (
              <span className="text-[11px] text-purple-200 truncate max-w-[180px]">
                {currentUser ? `Member: @${currentUser.username}` : `Guest: ${effectiveEmail}`}
              </span>
            )}
          </div>

          {/* Needs email prompt for guests */}
          {needsEmail && !currentUser && (
            <div className="p-3 bg-amber-50 border-b border-amber-200 text-xs">
              <form onSubmit={handleSaveEmail} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <span className="font-bold text-amber-900 shrink-0">Enter email to save conversation:</span>
                <input
                  type="email"
                  value={emailInput}
                  onChange={e => setEmailInput(e.target.value)}
                  placeholder="name@example.com"
                  className="flex-1 px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-gray-900 hover:bg-black text-white font-bold rounded-lg text-xs cursor-pointer shrink-0"
                >
                  Save Email
                </button>
              </form>
              {emailError && <p className="text-[11px] text-rose-600 mt-1 font-semibold">{emailError}</p>}
            </div>
          )}

          {statusBadge && (
            <div className="px-4 py-1.5 bg-emerald-50 border-b border-emerald-100 text-[11px] font-bold text-emerald-800 flex items-center gap-1.5">
              <span>{statusBadge}</span>
            </div>
          )}

          {/* Messages scroll */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-gray-50/40">
            {messages.map((m, i) => (
              <div key={i} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                <div className={`max-w-[85%] px-4 py-3 rounded-2xl text-xs sm:text-sm leading-relaxed whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'bg-gradient-to-r from-purple-700 to-indigo-700 text-white rounded-tr-xs shadow-sm'
                    : 'bg-white text-gray-800 rounded-tl-xs shadow-xs border border-gray-100'
                }`}>
                  <div>{m.text}</div>

                  {/* Account Deletion Appeal Card */}
                  {m.deleteAppealData && m.deleteAppealData.stage === 'ready_to_submit' && !deletionAppealStatus?.submitted && (
                    <div className="w-full bg-red-50 border border-red-300 rounded-xl p-3 text-xs text-red-900 mt-2 space-y-2">
                      <div className="flex items-center gap-1.5 font-black text-red-700">
                        <span>🗑️</span>
                        <span>Account Deletion Appeal</span>
                      </div>
                      {m.deleteAppealData.reason && (
                        <div className="text-[11px] bg-white p-2 rounded-lg border border-red-200 text-gray-800">
                          <span className="font-bold text-rose-600 block mb-0.5">Stated Reason:</span>
                          "{m.deleteAppealData.reason}"
                        </div>
                      )}
                      <p className="text-[11px] text-gray-600">
                        Account deletion is permanent. Confirm to send your deletion appeal to the Admin Panel.
                      </p>
                      <button
                        type="button"
                        disabled={isSubmittingAppeal}
                        onClick={() => handleSubmitAppeal(m.deleteAppealData?.reason)}
                        className="w-full py-2 bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-700 hover:to-rose-800 text-white font-bold rounded-lg shadow-sm text-xs transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <span>🗑️</span>
                        <span>{isSubmittingAppeal ? 'Submitting Appeal to Admin...' : 'Confirm & Submit Delete Appeal to Admin'}</span>
                      </button>
                    </div>
                  )}

                  {/* Deletion Appeal Submitted Badge */}
                  {deletionAppealStatus?.submitted && m.role === 'model' && (
                    <div className="w-full bg-emerald-50 border border-emerald-300 rounded-xl p-2 text-xs text-emerald-900 mt-2 flex items-center gap-1.5 font-bold">
                      <span>✅</span>
                      <span>Appeal Submitted to Admin Panel: #{deletionAppealStatus.appealId?.slice(0, 10)}</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex items-center gap-2 text-xs text-purple-700 font-bold ml-2">
                <div className="w-2 h-2 rounded-full bg-purple-600 animate-ping"></div>
                <span>Auksion AI Agent analyzing and formulating solution...</span>
              </div>
            )}
          </div>

          {/* Quick Suggestion Chips */}
          <div className="px-3 py-1.5 bg-gray-50 border-t border-gray-100 flex gap-1.5 overflow-x-auto scrollbar-hide shrink-0">
            <button
              type="button"
              onClick={() => handleSend("I want to post a vehicle for auction on Auksion.")}
              className="px-2.5 py-1 rounded-full bg-gradient-to-r from-purple-700 to-indigo-700 text-white text-[11px] font-bold shadow-xs whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1"
            >
              <span>🚗</span>
              <span>Post Vehicle for Auction / Sale</span>
            </button>
            <button
              type="button"
              onClick={() => handleSend("How do live auction bids and pre-stakes work?")}
              className="px-2 py-1 rounded-full bg-white border border-gray-200 text-[10px] font-medium text-gray-700 hover:bg-gray-100 whitespace-nowrap shrink-0"
            >
              Live Bidding Rules
            </button>
            <button
              type="button"
              onClick={() => handleSend("How to deposit funds into wallet?")}
              className="px-2 py-1 rounded-full bg-white border border-gray-200 text-[10px] font-medium text-gray-700 hover:bg-gray-100 whitespace-nowrap shrink-0"
            >
              Deposit Funds
            </button>
          </div>

          {/* Input bar */}
          <div className="p-3 bg-white border-t border-gray-100 flex gap-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSend()}
              placeholder={needsEmail && !currentUser ? "Please enter your email above to begin..." : "Describe your question or issue (e.g. deposit, bid, KYC)..."}
              disabled={needsEmail && !currentUser}
              className="flex-1 px-4 py-2.5 rounded-full bg-gray-50 border border-gray-200 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:bg-white text-gray-900 disabled:opacity-50"
            />
            <button
              onClick={handleSend}
              disabled={loading || !input.trim() || (needsEmail && !currentUser)}
              className="bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white p-2.5 rounded-full transition shadow-md disabled:opacity-50 cursor-pointer"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const RaiseTicketView = () => {
    const [category, setCategory] = useState('amount_related');
    const [subject, setSubject] = useState('');
    const [desc, setDesc] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [ticketError, setTicketError] = useState<string | null>(null);

    if (!currentUser) {
      return (
        <div className="animate-fade-in-right p-8 text-center glass-panel rounded-2xl">
          <p className="text-gray-600 font-bold mb-4">Please sign in to submit a support ticket.</p>
          <button onClick={() => onNavigate('auth')} className="bg-red-600 text-white font-bold px-6 py-2.5 rounded-xl cursor-pointer">
            Sign In / Register
          </button>
        </div>
      );
    }

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setTicketError(null);
      setSubmitted(true);
      try {
        const ticketNumber = generateRandomTicketId(8);
        await addDoc(collection(db, 'tickets'), {
          ticketNumber,
          ticketType: 'raised_ticket',
          userId: currentUser.id,
          username: currentUser.username || '',
          userEmail: currentUser.email || '',
          category,
          subject,
          description: desc,
          status: 'open',
          createdAt: Date.now()
        });
        setSubject('');
        setDesc('');
        setCategory('amount_related');
        setActiveSection('VIEW_TICKETS');
      } catch (err: any) {
        setTicketError('Error creating ticket: ' + (err?.message || 'Unknown error'));
      } finally {
        setSubmitted(false);
      }
    };

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.raiseTicket} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem]">
          {ticketError && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
              {ticketError}
            </div>
          )}
          {submitted ? (
            <div className="text-center py-10">
              <p className="font-bold text-gray-700">Submitting your ticket...</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400 bg-white">
                <option value="amount_related">Amount Related Query</option>
                <option value="account_related">Account Related Query</option>
                <option value="other">Other Query</option>
              </select>
              <input required value={subject} onChange={(e) => setSubject(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400" placeholder="Subject" />
              <textarea required value={desc} onChange={(e) => setDesc(e.target.value)} rows={4} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-red-400" placeholder="Description..." />
              <button type="submit" className="w-full bg-red-600 text-white font-bold py-3 rounded-xl shadow-lg hover:bg-red-700 transition-all cursor-pointer">Submit</button>
            </form>
          )}
        </div>
      </div>
    );
  };

  const ViewTicketsView = () => (
    <div className="animate-fade-in-right space-y-4">
      <SubViewHeader title={t.viewTickets || 'View Support Tickets'} onBack={() => setActiveSection('MENU')} />
      <UserTicketsView
        currentUser={effectiveUser}
        onRaiseTicket={() => setActiveSection('RAISE_TICKET')}
        onOpenAiAssistant={() => setActiveSection('AI_ASSISTANT')}
        onOpenContact={() => setActiveSection('CONTACT_US')}
        onOpenLiveChat={() => setActiveSection('CONTACT_US')}
      />
    </div>
  );

  const ContactSupportView = () => {
    const [selectedEmail, setSelectedEmail] = useState<'support@auksion.store' | 'information@auksion.store'>('support@auksion.store');
    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.contactSupport} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem] space-y-4">
          <div className="p-4 bg-white/80 rounded-xl border border-amber-200 space-y-2.5">
            <div className="flex items-start gap-3">
              <div className="bg-amber-100 p-3 rounded-full text-amber-700 shrink-0">
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
              </div>
              <div className="flex-1">
                <p className="text-xs text-amber-800 font-bold uppercase">Priority Phone Support</p>
                <p className="text-sm font-bold text-gray-900 mt-0.5">Incoming call from your region isn't available.</p>
                <p className="text-xs text-gray-600 mt-1">
                  Submit issue with phone number to receive a phone call from authorities. Working hours for outgoing calls: <strong>7:00 AM to 11:00 PM, 7 days a week</strong>.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveSection('CONTACT_US')}
                  className="mt-3 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl cursor-pointer transition-colors"
                >
                  Submit Request for Call
                </button>
              </div>
            </div>
          </div>

          <div className="p-4 bg-white/80 rounded-xl border border-gray-200 space-y-3">
            <div className="flex items-start gap-3">
              <div className="bg-blue-100 p-3 rounded-full text-blue-600 shrink-0">
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
              </div>
              <div className="flex-1 space-y-2">
                <p className="text-xs text-gray-500 font-bold uppercase">Email Inquiries</p>
                <p className="text-xs font-semibold text-emerald-700">Average response time : under 2 hours</p>
                <p className="text-xs font-bold text-gray-900">
                  In support, select the email from which your account has been created.
                </p>
                <div className="flex flex-wrap gap-2">
                  {(['support@auksion.store', 'information@auksion.store'] as const).map((addr) => (
                    <button
                      key={addr}
                      type="button"
                      onClick={() => setSelectedEmail(addr)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                        selectedEmail === addr
                          ? 'bg-red-50 border-red-400 text-red-700'
                          : 'bg-gray-50 border-gray-200 text-gray-700'
                      }`}
                    >
                      {addr}
                    </button>
                  ))}
                </div>
                {selectedEmail === 'support@auksion.store' ? (
                  <a
                    href={`mailto:support@auksion.store?subject=${encodeURIComponent('Support Inquiry - Auksion')}&body=${encodeURIComponent(`From: support@auksion.store\nTo: ${effectiveUser?.email || 'your-account-email'}\n\nPlease write your inquiry below:\n`)}`}
                    className="inline-block px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl transition-colors"
                  >
                    Contact Through Email
                  </a>
                ) : (
                  <a
                    href={`mailto:information@auksion.store?subject=${encodeURIComponent('Information Inquiry - Auksion')}`}
                    className="inline-block px-4 py-2 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl transition-colors"
                  >
                    Email information@auksion.store
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={() => setActiveSection('CONTACT_US')}
              className="py-2.5 px-4 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl cursor-pointer transition-colors"
            >
              Open Live Chat &amp; Contact Hub
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('VIEW_TICKETS')}
              className="py-2.5 px-4 bg-white border border-gray-200 hover:bg-gray-50 text-gray-800 text-xs font-bold rounded-xl cursor-pointer transition-colors"
            >
              View All My Tickets
            </button>
          </div>
        </div>
      </div>
    );
  };

  const ChangePasswordView = () => {
    const [currentPwd, setCurrentPwd] = useState('');
    const [newPwd, setNewPwd] = useState('');
    const [confirmPwd, setConfirmPwd] = useState('');
    const [pwdError, setPwdError] = useState<string | null>(null);
    const [pwdLoading, setPwdLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setPwdError(null);
      if (newPwd.length < 6) {
        setPwdError('New password must be at least 6 characters long.');
        return;
      }
      if (newPwd !== confirmPwd) {
        setPwdError('New passwords do not match.');
        return;
      }
      const fbUser = auth.currentUser;
      if (!fbUser || !fbUser.email) {
        setPwdError('Password changes require an email and password session.');
        return;
      }
      setPwdLoading(true);
      try {
        const credential = EmailAuthProvider.credential(fbUser.email, currentPwd);
        await reauthenticateWithCredential(fbUser, credential);
        await updatePassword(fbUser, newPwd);
        showNotice('Password updated successfully!', 'success');
        setActiveSection('MENU');
      } catch (err: any) {
        const code = err?.code || '';
        if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
          setPwdError('Current password is incorrect.');
        } else if (code === 'auth/weak-password') {
          setPwdError('Please choose a stronger password (at least 6 characters).');
        } else {
          setPwdError(err?.message || 'Unable to update password.');
        }
      } finally {
        setPwdLoading(false);
      }
    };

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title={t.changePassword || 'Change Password'} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem]">
            {pwdError && (
              <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                {pwdError}
              </div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
                <input
                  type="password"
                  required
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200"
                  placeholder="Current Password"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200"
                  placeholder="New Password"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200"
                  placeholder="Confirm New Password"
                />
                <button
                  type="submit"
                  disabled={pwdLoading}
                  className="w-full bg-red-600 hover:bg-red-700 text-white font-bold py-3 rounded-xl shadow-lg disabled:opacity-50 cursor-pointer"
                >
                  {pwdLoading ? 'Updating...' : 'Update Password'}
                </button>
            </form>
        </div>
      </div>
    );
  };

  const AccountView = () => {
    const fbUser = auth.currentUser;
    const providerIds = (fbUser?.providerData || []).map((p) => p?.providerId).filter(Boolean) as string[];
    const loginMethods: string[] = [];
    if (providerIds.includes('password')) loginMethods.push('Email & password');
    if (providerIds.includes('google.com')) loginMethods.push('Google sign-in');
    if (providerIds.includes('phone')) loginMethods.push('Phone number');
    if (loginMethods.length === 0 && providerIds.length > 0) loginMethods.push(providerIds.join(', '));
    const accountEmail = fbUser?.email || (effectiveUser as any)?.email || '';
    const emailVerified = fbUser ? fbUser.emailVerified : false;
    const phone = (effectiveUser as any)?.phoneNumber || '';
    const phoneVerified = Boolean((effectiveUser as any)?.phoneVerified);
    const createdAt = fbUser?.metadata?.creationTime ? new Date(fbUser.metadata.creationTime).toLocaleString() : '';
    const lastSignIn = fbUser?.metadata?.lastSignInTime ? new Date(fbUser.metadata.lastSignInTime).toLocaleString() : '';

    const Row: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
      <div className="p-4 border-b border-gray-100 last:border-0 flex justify-between items-start gap-4">
        <span className="text-xs font-bold uppercase tracking-wider text-gray-500 shrink-0">{label}</span>
        <span className="text-sm font-semibold text-gray-900 text-right break-all">{value}</span>
      </div>
    );

    return (
      <div className="animate-fade-in-right space-y-4">
        <SubViewHeader title={t.accountInfo || 'Account'} onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel rounded-2xl overflow-hidden">
          <Row label="Username" value={effectiveUser?.username ? `@${effectiveUser.username}` : '—'} />
          <Row
            label="Email"
            value={
              <span>
                {accountEmail || '—'}
                {accountEmail && (
                  <span className={`ms-2 text-[11px] font-bold px-2 py-0.5 rounded-full ${emailVerified ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>
                    {emailVerified ? 'Verified' : 'Not verified'}
                  </span>
                )}
              </span>
            }
          />
          <Row
            label="Phone number"
            value={
              phone ? (
                <span>
                  {phone}
                  <span className={`ms-2 text-[11px] font-bold px-2 py-0.5 rounded-full ${phoneVerified ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>
                    {phoneVerified ? 'Verified' : 'Not verified'}
                  </span>
                </span>
              ) : (
                <span className="text-gray-500 font-normal">Not added yet</span>
              )
            }
          />
          <Row label="Login method" value={loginMethods.length > 0 ? loginMethods.join(' + ') : '—'} />
          {createdAt && <Row label="Account created" value={createdAt} />}
          {lastSignIn && <Row label="Last sign-in" value={lastSignIn} />}
        </div>
        <p className="text-xs text-gray-500 px-1 leading-relaxed">
          Only you can see this page. Your phone number is never shown to other users unless you choose to share it inside a protected deal.
        </p>
      </div>
    );
  };

  const DevicesView = () => (
      <div className="animate-fade-in-right space-y-4">
          <div className="flex items-center justify-between">
            <SubViewHeader title={t.loginDevices || 'Login Devices'} onBack={() => setActiveSection('MENU')} />
            <button
              type="button"
              onClick={loadRealDevices}
              disabled={devicesLoading}
              className="mb-6 px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-xs font-semibold text-gray-700 cursor-pointer disabled:opacity-50"
            >
              {devicesLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
          <div className="glass-panel rounded-2xl overflow-hidden">
              {devicesLoading ? (
                <div className="p-8 text-center text-sm text-gray-500">Checking logged-in devices...</div>
              ) : devicesError ? (
                <div className="p-6 text-center text-sm text-red-600 space-y-2">
                  <p>{devicesError}</p>
                  <button
                    type="button"
                    onClick={loadRealDevices}
                    className="px-4 py-1.5 bg-red-600 text-white rounded-xl text-xs font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : loggedDevices.length === 0 ? (
                <div className="p-8 text-center text-sm text-gray-500">No active logged-in devices found.</div>
              ) : (
                loggedDevices.map((d) => (
                  <div
                    key={d.deviceId}
                    className={`p-4 border-b border-gray-100 last:border-0 flex justify-between items-center gap-3 ${d.isCurrent ? 'bg-green-50/50' : ''}`}
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-gray-900 text-sm truncate">
                        {d.browser} • {d.device}
                      </p>
                      <p className={`text-xs font-semibold ${d.isCurrent ? 'text-green-700' : 'text-gray-500'}`}>
                        {d.isCurrent
                          ? 'Current Session (Logged in now)'
                          : `Last active: ${new Date(d.lastActiveAt).toLocaleString()}`}
                      </p>
                      <p className="text-[11px] text-gray-400 mt-0.5 truncate">
                        {[d.os, d.ip && `IP: ${d.ip}`].filter(Boolean).join(' • ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={loggingOutDeviceId === d.deviceId}
                      onClick={() => handleLogoutDevice(d)}
                      className="text-xs text-red-600 font-bold border border-red-200 bg-white px-3 py-1.5 rounded-full hover:bg-red-50 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {loggingOutDeviceId === d.deviceId ? 'Signing out...' : (t.logOut || 'Log Out')}
                    </button>
                  </div>
                ))
              )}
          </div>
      </div>
  );

  const PlatformServicesView = () => {
    const [serviceType, setServiceType] = useState<'view_stock_insights' | 'boost_auction' | 'boost_bidding' | 'sales_commission'>('view_stock_insights');
    const [amount, setAmount] = useState('1999');
    const [processing, setProcessing] = useState(false);
    
    const isStockUnlocked = Boolean(effectiveUser?.hasStockInsightsAccess);
    const userWalletBalance = effectiveUser?.deposits ?? 0;

    const handleServiceSelect = (val: 'view_stock_insights' | 'boost_auction' | 'boost_bidding' | 'sales_commission') => {
      setServiceType(val);
      if (val === 'view_stock_insights') {
        setAmount('1999');
      } else if (val === 'boost_auction') {
        setAmount('500');
      } else if (val === 'boost_bidding') {
        setAmount('350');
      } else if (val === 'sales_commission') {
        setAmount('1000');
      }
    };

    const handleUnlockStockInsights = async () => {
      if (!currentUser) {
        alert("Please sign in to unlock platform services.");
        onNavigate('auth');
        return;
      }
      if (isAccountRestricted) {
        alert("Account suspended or restricted from wallet transactions.");
        return;
      }

      if (isStockUnlocked) {
        onNavigate('stock');
        return;
      }

      const cost = 1999;
      if (userWalletBalance < cost) {
        if (window.confirm(`Insufficient wallet balance. You have ₹${userWalletBalance.toLocaleString()}, but "View Stock Insights" requires ₹${cost.toLocaleString()} from your wallet. Would you like to go to My Wallet to deposit funds?`)) {
          onNavigate('wallet');
        }
        return;
      }

      const confirmed = window.confirm(`Unlock "View Stock Insights" for ₹${cost.toLocaleString()}? This will deduct ₹${cost.toLocaleString()} from your wallet balance and permanently add the 📦 Stock tab to your bottom navigation bar.`);
      if (!confirmed) return;

      setProcessing(true);
      try {
        const res = await authFetch('/api/wallet/spend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: cost,
            serviceName: 'Platform Utility: View Stock Insights (Unlocked Stock in bottom navigation)',
            serviceKey: 'stock_insights'
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to activate Stock Insights');
        }
        onUpdateCurrentUser?.({ deposits: data.newBalance, hasStockInsightsAccess: true });
        alert('🎉 "View Stock Insights" utility successfully activated! The 📦 Stock option has been added to your bottom navigation bar.');
        onNavigate('stock');
      } catch (err: any) {
        alert("Error activating Stock Insights: " + err.message);
      } finally {
        setProcessing(false);
      }
    };

    const handlePayGeneric = async () => {
      if (!currentUser) {
        alert("Please sign in to access platform services.");
        onNavigate('auth');
        return;
      }
      if (isAccountRestricted) {
        alert("Account suspended or restricted from wallet transactions.");
        return;
      }

      if (serviceType === 'view_stock_insights') {
        return handleUnlockStockInsights();
      }

      const val = parseInt(amount, 10);
      if (isNaN(val) || val <= 0) return alert('Invalid amount');
      if (val > userWalletBalance) {
        if (window.confirm(`Insufficient funds in wallet (Available: ₹${userWalletBalance.toLocaleString()}). Go to My Wallet to deposit?`)) {
          onNavigate('wallet');
        }
        return;
      }
      
      const confirmMsg = `Pay ₹${val.toLocaleString()} from your wallet for ${serviceType.replace(/_/g, ' ')}?`;
      if (!window.confirm(confirmMsg)) return;

      setProcessing(true);
      try {
        const res = await authFetch('/api/wallet/spend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: val,
            serviceName: `Platform Service: ${serviceType.replace(/_/g, ' ')}`,
            serviceKey: serviceType
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to purchase service');
        }
        onUpdateCurrentUser?.({ deposits: data.newBalance });
        alert('Service purchased successfully!');
        setActiveSection('MENU');
      } catch (err: any) {
        alert("Error purchasing service: " + err.message);
      } finally {
        setProcessing(false);
      }
    };

    return (
      <div className="animate-fade-in-right space-y-6">
        <SubViewHeader title="Platform Services & Utilities" onBack={() => setActiveSection('MENU')} />

        {/* Current Wallet Balance Header Card */}
        <div className="bg-gradient-to-r from-slate-900 to-gray-800 text-white rounded-3xl p-5 shadow-xl flex items-center justify-between">
          <div>
            <p className="text-xs uppercase tracking-wider text-gray-400 font-bold">Your Available Wallet Balance</p>
            <p className="text-2xl font-black text-emerald-400 mt-1">₹{userWalletBalance.toLocaleString()}</p>
          </div>
          <button 
            type="button"
            onClick={() => onNavigate('wallet')}
            className="px-3.5 py-2 bg-white/10 hover:bg-white/20 border border-white/20 rounded-xl text-xs font-bold text-white transition-all flex items-center gap-1.5"
          >
            <span>🪙</span>
            <span>Manage Wallet</span>
          </button>
        </div>

        {/* FEATURED UTILITY CARD: View Stock Insights */}
        <div className={`p-6 rounded-3xl border transition-all ${
          isStockUnlocked 
            ? 'bg-emerald-50/80 border-emerald-300 dark:bg-emerald-950/20 dark:border-emerald-800' 
            : 'bg-gradient-to-br from-amber-50 via-white to-orange-50 border-amber-300/80 shadow-lg shadow-amber-500/10'
        }`}>
          <div className="flex items-start justify-between gap-4 mb-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 text-white flex items-center justify-center text-2xl shadow-md">
                📦
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-black text-gray-900">View Stock Insights</h3>
                  <span className="text-[10px] uppercase font-black px-2 py-0.5 rounded-full bg-amber-500 text-white tracking-wide">
                    Utility
                  </span>
                </div>
                <p className="text-xs font-semibold text-gray-500">Search & lookup vehicles by 8-9 digit unique stock numbers</p>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="text-xl font-black text-gray-900">₹1,999</span>
              <p className="text-[10px] text-gray-400 font-medium">One-time Wallet deduction</p>
            </div>
          </div>

          <p className="text-xs text-gray-600 leading-relaxed mb-4">
            Activate the official Stock Dossier utility to browse verified auction warehouse stock, search by 8-9 digit unique stock numbers, check reserve benchmarks, and evaluate vehicle inventory records. Paying for this utility automatically unlocks the <strong>📦 Stock</strong> option directly in your persistent bottom navigation bar.
          </p>

          <div className="bg-white/80 dark:bg-slate-900/80 rounded-2xl p-3 border border-amber-200/60 mb-4 flex items-center justify-between text-xs font-semibold">
            <span className="text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
              <span>📱</span>
              <span>Bottom Navigation Stock Tab:</span>
            </span>
            {isStockUnlocked ? (
              <span className="inline-flex items-center gap-1 text-emerald-600 font-bold bg-emerald-100 px-2.5 py-1 rounded-full text-[11px]">
                <span>✓</span> Active & Unlocked
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-800 font-bold bg-amber-100 px-2.5 py-1 rounded-full text-[11px]">
                <span>🔒</span> Locked (Requires ₹1,999)
              </span>
            )}
          </div>

          {isStockUnlocked ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onNavigate('stock')}
                className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-sm"
              >
                <span>📦</span>
                <span>Open Stock Inventory & Search by Stock Number</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={processing}
              onClick={handleUnlockStockInsights}
              className={`w-full py-3.5 px-4 rounded-xl font-bold text-white shadow-lg transition-all flex items-center justify-center gap-2 text-sm ${
                userWalletBalance >= 1999
                  ? 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 shadow-orange-500/25 cursor-pointer'
                  : 'bg-gradient-to-r from-gray-700 to-gray-800 hover:from-gray-800 hover:to-gray-900 shadow-gray-500/20'
              }`}
            >
              {processing ? (
                <span>Activating Stock Insights...</span>
              ) : userWalletBalance >= 1999 ? (
                <>
                  <span>⚡ Pay ₹1,999 from Wallet & Add Stock to Bottom Nav</span>
                </>
              ) : (
                <>
                  <span>Deposit Funds in Wallet to Unlock (₹{userWalletBalance.toLocaleString()} / ₹1,999)</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* OTHER PLATFORM SERVICES FORM */}
        <div className="glass-panel p-6 rounded-[2rem] space-y-5">
          <div>
             <h3 className="text-base font-bold text-gray-900 mb-1">Additional Platform Services</h3>
             <p className="text-xs text-gray-600">Select any platform service to boost listings or pay sales commissions. Deductions are processed directly from your Auksion wallet.</p>
          </div>
          
          <div className="space-y-3">
             <label className="block text-xs font-bold uppercase tracking-wider text-gray-600">Choose Service</label>
             <select 
               value={serviceType} 
               onChange={(e) => handleServiceSelect(e.target.value as any)} 
               className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm bg-white"
             >
                <option value="view_stock_insights">View Stock Insights (₹1,999 — Unlocks Bottom Nav)</option>
                <option value="boost_auction">Boost Vehicle Auction (₹500)</option>
                <option value="boost_bidding">Boost Bidding on Homepage (₹350)</option>
                <option value="sales_commission">Pay Sales Commission (Custom amount)</option>
             </select>
          </div>

          <div className="space-y-3">
             <label className="block text-xs font-bold uppercase tracking-wider text-gray-600">Cost / Amount (₹)</label>
             <input 
               type="number" 
               value={amount} 
               readOnly={serviceType === 'view_stock_insights'}
               onChange={(e) => setAmount(e.target.value)} 
               className={`w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm ${
                 serviceType === 'view_stock_insights' ? 'bg-gray-100 font-bold text-gray-700 cursor-not-allowed' : 'bg-white'
               }`} 
               placeholder="Enter amount..." 
             />
          </div>

          <button 
            type="button"
            disabled={processing}
            onClick={handlePayGeneric} 
            className="w-full py-3.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold rounded-xl shadow-md transition-all text-sm"
          >
            {processing ? 'Processing...' : `Pay ₹${amount || 0} from Wallet`}
          </button>
        </div>
      </div>
    );
  };

  const PromotionsView = () => {
    const [amount, setAmount] = useState('2000');
    const [description, setDescription] = useState('');
    
    const handlePay = async () => {
      if (!currentUser) {
        alert("Please sign in to collaborate or run promotional campaigns.");
        onNavigate('auth');
        return;
      }

      const val = parseInt(amount, 10);
      if (isNaN(val) || val <= 0) return alert('Invalid amount');
      if (!description.trim()) return alert('Please enter campaign description.');
      if (isAccountRestricted) return alert('Account suspended or restricted from wallet transactions.');
      if (val > (effectiveUser?.deposits ?? 0)) return alert('Insufficient funds in wallet.');
      
      const confirmMsg = `Pay ₹${val} for Promotional Collaboration from your wallet?`;
      if (!window.confirm(confirmMsg)) return;

      try {
        const res = await authFetch('/api/wallet/spend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: val,
            serviceName: `Promotional Campaign: ${description}`,
            serviceKey: 'promotion_campaign'
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed paying for promotion');
        }
        onUpdateCurrentUser?.({ deposits: data.newBalance });
        alert('Promotion campaign submitted successfully!');
        setActiveSection('MENU');
      } catch (err: any) {
        alert("Error paying for promotion: " + err.message);
      }
    };

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title="Promotions & Advertising" onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem] space-y-6">
          <div>
             <h3 className="text-xl font-bold text-gray-900 mb-2">Collaborate with Us</h3>
             <p className="text-sm text-gray-600">Run ads, promotions, or collaboration campaigns on our platform. Provide details of your campaign below.</p>
          </div>
          <div className="space-y-4">
             <label className="block text-sm font-semibold text-gray-700">Campaign Details</label>
             <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm" placeholder="e.g. Instagram promotion for a brand..." />
          </div>
          <div className="space-y-4">
             <label className="block text-sm font-semibold text-gray-700">Campaign Budget (₹)</label>
             <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm" placeholder="Enter budget..." />
          </div>
          <button onClick={handlePay} className="w-full py-4 bg-gray-900 hover:bg-black text-white font-bold rounded-xl shadow-md">
            Pay ₹{amount || 0} from Wallet
          </button>
        </div>
      </div>
    );
  };

  const DonationsView = () => {
    const [amount, setAmount] = useState('100');
    const [isAnonymous, setIsAnonymous] = useState(false);
    
    const handlePay = async () => {
      if (!currentUser) {
        alert("Please sign in to make a donation.");
        onNavigate('auth');
        return;
      }

      const val = parseInt(amount, 10);
      if (isNaN(val) || val <= 0) return alert('Invalid amount');
      if (isAccountRestricted) return alert('Account suspended or restricted from wallet transactions.');
      if (val > (effectiveUser?.deposits ?? 0)) return alert('Insufficient funds in wallet.');
      
      const confirmMsg = `Donate ₹${val} to Auksion Foundation?`;
      if (!window.confirm(confirmMsg)) return;

      try {
        const res = await authFetch('/api/wallet/spend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: val,
            serviceName: `Donation to Auksion Foundation${isAnonymous ? ' (Anonymous)' : ''}`,
            serviceKey: 'foundation_donation'
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed processing donation');
        }
        onUpdateCurrentUser?.({ deposits: data.newBalance });
        alert('Thank you for your generous donation!');
        setActiveSection('MENU');
      } catch (err: any) {
        alert("Error processing donation: " + err.message);
      }
    };

    return (
      <div className="animate-fade-in-right">
        <SubViewHeader title="Make a Donation" onBack={() => setActiveSection('MENU')} />
        <div className="glass-panel p-6 rounded-[2rem] space-y-6">
          <div className="text-center">
             <div className="w-16 h-16 bg-red-100 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
             </div>
             <h3 className="text-xl font-bold text-gray-900 mb-2">Support Auksion Foundation</h3>
             <p className="text-sm text-gray-600 mb-6">Your donations help us improve the community and support local charities. You can choose to remain publicly anonymous.</p>
          </div>
          
          <div className="space-y-4 bg-gray-50 p-4 rounded-xl">
             <label className="block text-sm font-semibold text-gray-700">Donation Amount (₹)</label>
             <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full px-4 py-3 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm" placeholder="Enter amount..." />
          </div>

          <label className="flex items-center gap-3 p-4 border border-gray-100 rounded-xl cursor-pointer hover:bg-gray-50">
             <input type="checkbox" checked={isAnonymous} onChange={(e) => setIsAnonymous(e.target.checked)} className="w-5 h-5 text-red-600 rounded focus:ring-red-500 border-gray-300" />
             <div>
               <p className="text-sm font-bold text-gray-900">Donate Anonymously</p>
               <p className="text-xs text-gray-500">Your details will be kept private and only used for lawful compliance.</p>
             </div>
          </label>

          <button onClick={handlePay} className="w-full py-4 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-md flex items-center justify-center gap-2">
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
            Donate ₹{amount || 0}
          </button>
        </div>
      </div>
    );
  };

  // --- Render ---

  const isInfoView = ['LEGAL_AGREEMENT', 'TERMS_CONDITIONS', 'PRIVACY_POLICY', 'COOKIE_POLICY', 'HELP_CENTRE', 'FAQS', 'HELP_GUIDES', 'CONTACT_US', 'INFO_HUB'].includes(activeSection);

  return (
    <div className={`mx-auto px-4 py-8 pb-32 animate-fade-in-up relative transition-all duration-300 ${isInfoView ? 'max-w-5xl' : 'max-w-2xl'}`}>
      
      {/* Confirmation Modal */}
      {showDownloadConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowDownloadConfirm(false)}></div>
          <div className="relative bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl animate-fade-in-up">
            <h3 className="text-xl font-bold text-gray-900 mb-2">{t.downloadData}</h3>
            <div className="bg-red-50 border border-red-100 p-3 rounded-lg mb-4">
              <p className="text-rose-700 text-xs font-bold uppercase mb-1">Warning</p>
              <p className="text-red-600 text-sm">Contains sensitive personal info.</p>
            </div>
            <p className="text-gray-600 text-sm mb-6">Select a format to download your account history.</p>
            <div className="flex flex-col gap-3">
              <button 
                onClick={() => executeDownload('json')}
                className="w-full py-3 rounded-xl border-2 border-gray-100 hover:border-red-100 hover:bg-red-50 text-gray-800 font-bold transition-all flex items-center justify-center gap-2"
              >
                Download JSON
              </button>
              <button 
                onClick={() => executeDownload('html')}
                className="w-full py-3 rounded-xl border-2 border-gray-100 hover:border-red-100 hover:bg-red-50 text-gray-800 font-bold transition-all flex items-center justify-center gap-2"
              >
                Download HTML
              </button>
               <button 
                onClick={() => setShowDownloadConfirm(false)}
                className="w-full py-2 text-gray-400 font-medium hover:text-gray-600 mt-2"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {isAccountRestricted && (
        <div className="mb-4 p-4 rounded-2xl bg-red-50 border border-red-200 text-red-900 flex items-start gap-3">
          <span className="text-xl">⛔</span>
          <div className="text-xs leading-relaxed">
            <p className="font-black uppercase text-rose-800">Account Suspended or Restricted</p>
            <p className="mt-0.5 text-red-700">
              Status: <strong>{effectiveUser?.isDeleted ? 'Deleted' : effectiveUser?.isRevoked ? 'Revoked' : effectiveUser?.suspensionStatus}</strong>.
              Financial utilities and account modifications are locked.
            </p>
          </div>
        </div>
      )}

      {settingsNotice && (
        <div className={`mb-4 px-4 py-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
          settingsNotice.type === 'error'
            ? 'bg-red-50 border-red-200 text-red-700'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
        }`}>
          <span>{settingsNotice.message}</span>
          <button type="button" onClick={() => setSettingsNotice(null)} className="text-xs font-bold opacity-70 hover:opacity-100 cursor-pointer">✕</button>
        </div>
      )}

      {/* Add Account Modal */}
      {showAddAccountModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowAddAccountModal(false)}></div>
          <div className="relative bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">{t.addAccount || 'Add Account'}</h3>
              <button
                type="button"
                onClick={() => setShowAddAccountModal(false)}
                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Sign in with another Auksion account to save it on this device for instant switching.
            </p>
            {addAccountError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                {addAccountError}
              </div>
            )}
            <form onSubmit={handleAddEmailAccount} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">{t.email || 'Email address'}</label>
                <input
                  type="email"
                  required
                  value={addEmail}
                  onChange={(e) => setAddEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">{t.password || 'Password'}</label>
                <input
                  type="password"
                  required
                  value={addPassword}
                  onChange={(e) => setAddPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>
              <button
                type="submit"
                disabled={addAccountLoading}
                className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold text-sm rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
              >
                {addAccountLoading ? 'Signing in...' : (t.signIn || 'Sign In')}
              </button>
            </form>
            <div className="relative py-1">
              <div className="border-t border-gray-200"></div>
              <span className="bg-white px-2 text-[11px] text-gray-400 font-medium absolute left-1/2 -translate-x-1/2 -translate-y-1/2">
                {t.orContinue || 'Or continue with'}
              </span>
            </div>
            <div className="grid grid-cols-1">
              <button
                type="button"
                disabled={addAccountLoading}
                onClick={() => handleAddOAuthAccount('google')}
                className="w-full py-2.5 px-3 border border-gray-200 rounded-xl text-xs font-bold text-gray-800 hover:bg-gray-50 cursor-pointer disabled:opacity-50"
              >
                Google
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddAccountModal(false);
                onLogout();
              }}
              className="w-full py-2 text-xs font-semibold text-gray-600 hover:text-red-600 cursor-pointer"
            >
              {t.createAccount || 'Create a New Account'}
            </button>
          </div>
        </div>
      )}

      {/* Switch Account Modal */}
      {showSwitchAccountModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowSwitchAccountModal(false)}></div>
          <div className="relative bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">{t.switchAccount || 'Switch Account'}</h3>
              <button
                type="button"
                onClick={() => setShowSwitchAccountModal(false)}
                className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            {switchError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                {switchError}
              </div>
            )}

            <div className="overflow-y-auto space-y-2.5 pr-1">
              {savedAccounts.length === 0 ? (
                <div className="p-6 text-center text-sm text-gray-500">
                  No saved accounts on this device yet.
                </div>
              ) : (
                savedAccounts.map((acc) => {
                  const isActive = effectiveUser?.id === acc.uid;
                  const needsPasswordPrompt = switchTargetAcc?.uid === acc.uid;
                  return (
                    <div
                      key={acc.uid}
                      className={`p-3 rounded-xl border ${isActive ? 'border-emerald-300 bg-emerald-50/50' : 'border-gray-200 bg-gray-50/40'}`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <img
                            src={acc.avatarUrl || `https://i.pravatar.cc/150?u=${acc.uid}`}
                            alt={acc.username}
                            className="w-10 h-10 rounded-full object-cover border border-gray-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-sm text-gray-900 truncate">@{acc.username}</span>
                              {isActive && (
                                <span className="text-[10px] font-bold bg-emerald-600 text-white px-2 py-0.5 rounded-full">
                                  Active
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-gray-500 truncate">{acc.email || acc.fullName}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isActive && (
                            <button
                              type="button"
                              disabled={addAccountLoading || switchLoadingUid === acc.uid}
                              onClick={() => {
                                setSwitchError(null);
                                if (acc.providerId === 'google.com') {
                                  void handleAddOAuthAccount('google', acc.email);
                                } else {
                                  setSwitchTargetAcc(acc);
                                  setSwitchPassword('');
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                              Switch
                            </button>
                          )}
                          {!isActive && (
                            <button
                              type="button"
                              title="Remove saved account"
                              onClick={() => {
                                const next = removeSavedAccount(acc.uid);
                                setSavedAccounts(next);
                                if (switchTargetAcc?.uid === acc.uid) setSwitchTargetAcc(null);
                              }}
                              className="p-1.5 text-gray-400 hover:text-red-600 text-xs font-bold cursor-pointer"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>

                      {needsPasswordPrompt && (
                        <form onSubmit={handleConfirmPasswordSwitch} className="mt-3 pt-3 border-t border-gray-200 flex gap-2">
                          <input
                            type="password"
                            required
                            value={switchPassword}
                            onChange={(e) => setSwitchPassword(e.target.value)}
                            placeholder="Confirm password to switch"
                            className="flex-1 px-3 py-1.5 rounded-lg border border-gray-200 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                          />
                          <button
                            type="submit"
                            disabled={switchLoadingUid === acc.uid}
                            className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-black text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {switchLoadingUid === acc.uid ? 'Switching...' : 'Confirm'}
                          </button>
                        </form>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setShowSwitchAccountModal(false);
                setAddAccountError(null);
                setShowAddAccountModal(true);
              }}
              className="w-full py-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl cursor-pointer"
            >
              + {t.addAccount || 'Add Account'}
            </button>
          </div>
        </div>
      )}

      {/* Render Main Menu or Sub-View */}
      {activeSection === 'MENU' ? (
        <SettingsMenu 
           t={t}
           currentUser={effectiveUser}
           currentLanguage={currentLanguage}
           textSizePx={effectiveTextSizePx}
           themeMode={effectiveThemeMode}
           onThemeChange={handleThemeChange}
           isGoogleSignIn={isGoogleSignIn}
           isPrivate={isPrivate}
           isSavingPrivacy={isSavingPrivacy}
           onPrivacyChange={handlePrivacyChange}
           setActiveSection={setActiveSection}
           onNavigate={onNavigate}
           onLogout={onLogout}
           setShowDownloadConfirm={setShowDownloadConfirm}
           onOpenAddAccount={() => {
             setAddAccountError(null);
             setShowAddAccountModal(true);
           }}
           onOpenSwitchAccount={() => {
             setSavedAccounts(getSavedAccounts());
             setSwitchError(null);
             setSwitchTargetAcc(null);
             setShowSwitchAccountModal(true);
           }}
           savedAccountsCount={savedAccounts.length}
           blockedCount={blockedUsers.length}
        />
      ) : (
         <>
            {activeSection === 'EDIT_PROFILE' && <EditProfileView />}
            {activeSection === 'WALLET' && <WalletView currentUser={effectiveUser} onNavigate={onNavigate} onUpdateCurrentUser={onUpdateCurrentUser} />}
            {activeSection === 'BLOCKED_USERS' && <BlockedUsersView />}
            {activeSection === 'TEXT_SIZE' && <TextSizeView />}
            {activeSection === 'LANGUAGES' && <LanguageView />}
            {activeSection === 'VERIFY' && <VerifyView />}
            {activeSection === 'AI_ASSISTANT' && <AIAssistantView />}
            {activeSection === 'RAISE_TICKET' && <RaiseTicketView />}
            {activeSection === 'VIEW_TICKETS' && <ViewTicketsView />}
            {activeSection === 'CONTACT_SUPPORT' && <ContactSupportView />}
            {activeSection === 'CHANGE_PASSWORD' && !isGoogleSignIn && <ChangePasswordView />}
            {activeSection === 'DEVICES' && <DevicesView />}
            {activeSection === 'ACCOUNT' && <AccountView />}
            {activeSection === 'PLATFORM_SERVICES' && <PlatformServicesView />}
            {activeSection === 'PROMOTIONS' && <PromotionsView />}
            {activeSection === 'DONATE' && <DonationsView />}

            {/* Legal Agreement, Privacy, Help & Support Hub */}
            {isInfoView && (
              <div className="w-full">
                <SubViewHeader 
                  title={
                    activeSection === 'LEGAL_AGREEMENT' || activeSection === 'TERMS_CONDITIONS' ? 'Legal Agreement & Terms of Service' :
                    activeSection === 'PRIVACY_POLICY' ? 'Privacy Policy & Data Security' :
                    activeSection === 'COOKIE_POLICY' ? 'Cookie Policy & Auto-Recovery' :
                    activeSection === 'HELP_CENTRE' ? 'Auksion Help Centre' :
                    activeSection === 'FAQS' ? "Frequently Asked Questions (FAQ's)" :
                    activeSection === 'HELP_GUIDES' ? 'Help & Bidding Guides' :
                    activeSection === 'CONTACT_US' ? 'Contact Auksion Support' :
                    'Customer Support & Legal Hub'
                  }
                  onBack={() => setActiveSection('MENU')}
                />
                <HomeInfoPages
                  currentUser={currentUser}
                  activeSection={
                    activeSection === 'LEGAL_AGREEMENT' || activeSection === 'TERMS_CONDITIONS' ? 'terms' :
                    activeSection === 'PRIVACY_POLICY' ? 'privacy' :
                    activeSection === 'COOKIE_POLICY' ? 'cookies' :
                    activeSection === 'HELP_CENTRE' ? 'help_center' :
                    activeSection === 'FAQS' ? 'faq' :
                    activeSection === 'HELP_GUIDES' ? 'help' :
                    activeSection === 'CONTACT_US' ? 'contact' :
                    (initialInfoTab || 'terms')
                  }
                  onNavigate={onNavigate}
                  onOpenVerification={() => setActiveSection('VERIFY')}
                  onJoinAuction={onJoinAuction}
                  onTodaysAuctions={onTodaysAuctions}
                  onAuctionCalendar={onAuctionCalendar}
                  onOpenAiAgent={onOpenAiAgent || (() => setActiveSection('AI_ASSISTANT'))}
                  onOpenViewTickets={() => {
                    setActiveSection('VIEW_TICKETS');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  embeddedInSettings={true}
                  onBackToMenu={() => setActiveSection('MENU')}
                />
              </div>
            )}
         </>
      )}

    </div>
  );
};