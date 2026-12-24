import React, { useState, useRef, useEffect } from 'react';
import {
  PlusCircle,
  Wallet,
  User as UserIcon,
  Settings as SettingsIcon,
  HelpCircle,
  ShieldCheck,
  LayoutDashboard,
  LogOut,
  ChevronDown,
  Menu,
  X,
  Gavel,
  Bell,
} from 'lucide-react';
import { User } from '../types';
import { TRANSLATIONS } from '../constants';

interface NavbarProps {
  onNavigate: (page: string) => void;
  activePage: string;
  currentUser?: User;
  currentLanguage?: string;
  onOpenVerification?: () => void;
  onLogout?: () => void;
  unreadChatCount?: number;
  unreadNotificationCount?: number;
  hasStockAccess?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  onNavigate,
  activePage,
  currentUser,
  currentLanguage = 'English (US)',
  onOpenVerification,
  onLogout,
  unreadNotificationCount = 0,
}) => {
  const t = TRANSLATIONS[currentLanguage] || TRANSLATIONS['English (US)'];
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  const isStaff = Boolean(
    currentUser &&
      ['admin', 'finance', 'accountant', 'support', 'employee'].includes(currentUser.role)
  );

  useEffect(() => {
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
  }, [activePage]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(target)) {
        setProfileMenuOpen(false);
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setMobileMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileMenuOpen(false);
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const navLinkClass = (isActive: boolean) =>
    `relative inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-red-600 ${
      isActive
        ? 'bg-slate-100 text-slate-900 font-semibold'
        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
    }`;

  return (
    <>
      {/* Compact Mobile Header (keeps Wallet + Profile on all pages, and swaps Profile to Hamburger Menu on Profile page) */}
      <header className="md:hidden sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 h-14 px-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-red-600 rounded-lg px-1"
        >
          <span className="inline-flex items-center gap-2">
            <img src="/logo.svg" alt="" aria-hidden="true" className="w-7 h-7 rounded-lg" />
            <span>Auk<span className="text-red-600">sion</span></span>
          </span>
        </button>

        <div className="flex items-center gap-2 shrink-0" ref={mobileMenuRef}>
          {currentUser ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                aria-label="Notifications"
                className={`relative min-h-[36px] min-w-[36px] p-1.5 rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                  activePage === 'notifications'
                    ? 'border-red-600 bg-red-50 text-red-600'
                    : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationCount > 0 && (
                  <span className="absolute -top-1.5 -end-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold leading-none flex items-center justify-center tabular-nums ring-2 ring-white">
                    {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => onNavigate('wallet')}
                className="min-h-[36px] px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-900 text-xs font-semibold tabular-nums inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Wallet className="w-3.5 h-3.5 text-slate-600" />
                <span>₹{(currentUser.deposits || 0).toLocaleString()}</span>
              </button>

              {activePage === 'profile' ? (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen((prev) => !prev)}
                    aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
                    aria-expanded={mobileMenuOpen}
                    aria-haspopup="menu"
                    className={`min-h-[40px] min-w-[40px] p-1 rounded-xl border flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-red-600 ${
                      mobileMenuOpen
                        ? 'border-red-600 bg-red-50 text-red-600'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    {mobileMenuOpen ? (
                      <X className="w-5 h-5" />
                    ) : (
                      <Menu className="w-5 h-5" />
                    )}
                  </button>

                  {mobileMenuOpen && (
                    <div
                      role="menu"
                      className="absolute end-0 mt-2 w-60 bg-white border border-slate-200 rounded-2xl shadow-lg py-1.5 z-50"
                    >
                      <div className="px-3.5 py-2.5 border-b border-slate-100 text-start">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {currentUser.fullName || currentUser.username}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          @{currentUser.username}
                        </p>
                      </div>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onNavigate('participated');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-sm font-medium text-slate-800 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Gavel className="w-4 h-4 text-slate-500" />
                        <span>Participated</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onNavigate('settings');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-sm font-medium text-slate-800 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                      >
                        <SettingsIcon className="w-4 h-4 text-slate-500" />
                        <span>{t.settings || 'Settings'}</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onNavigate('sell');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                      >
                        <PlusCircle className="w-4 h-4 text-slate-500" />
                        <span>{t.sell || 'Sell Vehicle'}</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onNavigate('support');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                      >
                        <HelpCircle className="w-4 h-4 text-slate-500" />
                        <span>{t.helpSupport || 'Help & Support'}</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          if (onOpenVerification) onOpenVerification();
                          else onNavigate('settings');
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center justify-between cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <ShieldCheck
                            className={`w-4 h-4 ${
                              currentUser.isVerified ? 'text-emerald-600' : 'text-slate-500'
                            }`}
                          />
                          <span>{t.verifyAccount || 'Identity Verification'}</span>
                        </span>
                        <span
                          className={`text-xs font-medium ${
                            currentUser.isVerified ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {currentUser.isVerified ? 'Verified' : 'Pending'}
                        </span>
                      </button>

                      {isStaff && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMobileMenuOpen(false);
                            onNavigate('admin');
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-sm font-medium text-slate-900 hover:bg-slate-50 flex items-center gap-2.5 border-t border-slate-100 mt-1 pt-2 cursor-pointer"
                        >
                          <LayoutDashboard className="w-4 h-4 text-slate-600" />
                          <span>Admin Panel</span>
                        </button>
                      )}

                      {onLogout && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMobileMenuOpen(false);
                            onLogout();
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-sm text-red-600 hover:bg-red-50 flex items-center gap-2.5 border-t border-slate-100 mt-1 pt-2 cursor-pointer"
                        >
                          <LogOut className="w-4 h-4" />
                          <span>{t.logOut || 'Sign Out'}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onNavigate('profile')}
                  aria-label="Open Profile"
                  className="min-h-[40px] min-w-[40px] p-1 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center transition-colors cursor-pointer"
                >
                  {currentUser.avatarUrl ? (
                    <img
                      src={currentUser.avatarUrl}
                      alt={currentUser.username || 'Profile'}
                      referrerPolicy="no-referrer"
                      className="w-7 h-7 rounded-full object-cover"
                    />
                  ) : (
                    <UserIcon className="w-4 h-4 text-slate-700" />
                  )}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('auth')}
              className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}
        </div>
      </header>

      {/* Desktop Top Navigation Bar */}
      <header className="hidden md:block sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-red-600 rounded-lg px-1"
          >
            Auk<span className="text-red-600">sion</span>
          </button>

          {/* Zone 2: Concise Single-Line Navigation Links (Auctions, Search, Stock & Chat live in BottomNav) */}
          <nav aria-label="Primary Navigation" className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onNavigate('sell')}
              className={navLinkClass(activePage === 'sell')}
            >
              <PlusCircle className="w-4 h-4" />
              <span>{t.sell || 'Sell Vehicle'}</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('wallet')}
              className={navLinkClass(activePage === 'wallet')}
            >
              <Wallet className="w-4 h-4" />
              <span>{t.wallet || 'Wallet'}</span>
              {currentUser && (
                <span className="text-xs font-semibold text-slate-500 tabular-nums ml-0.5">
                  ₹{(currentUser.deposits || 0).toLocaleString()}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className={navLinkClass(activePage === 'settings')}
            >
              <SettingsIcon className="w-4 h-4" />
              <span>{t.settings || 'Settings'}</span>
            </button>
          </nav>

          {/* Zone 3: Primary Account / Notification Bell / Sign In Action */}
          <div className="flex items-center gap-2.5 shrink-0" ref={menuRef}>
            {currentUser && (
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                aria-label="Notifications"
                className={`relative min-h-[38px] min-w-[38px] p-2 rounded-xl border flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-red-600 ${
                  activePage === 'notifications'
                    ? 'bg-red-50 border-red-300 text-red-600'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Bell className="w-4 h-4" />
                {unreadNotificationCount > 0 && (
                  <span className="absolute -top-1.5 -end-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold leading-none flex items-center justify-center tabular-nums ring-2 ring-white">
                    {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                  </span>
                )}
              </button>
            )}
            {currentUser ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((prev) => !prev)}
                  aria-expanded={profileMenuOpen}
                  aria-haspopup="menu"
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-red-600 ${
                    activePage === 'profile' ||
                    activePage === 'support' ||
                    activePage === 'admin' ||
                    profileMenuOpen
                      ? 'bg-slate-100 border-slate-300 text-slate-900'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <img
                    src={
                      currentUser.avatarUrl ||
                      `https://i.pravatar.cc/150?u=${currentUser.id}`
                    }
                    alt={currentUser.username || 'Profile'}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full object-cover border border-slate-200"
                  />
                  <span className="max-w-[110px] truncate">{t.profile || 'Profile'}</span>
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                </button>

                {profileMenuOpen && (
                  <div
                    role="menu"
                    className="absolute end-0 mt-2 w-56 bg-white border border-slate-200 rounded-2xl shadow-lg py-1.5 z-50"
                  >
                    <div className="px-3.5 py-2.5 border-b border-slate-100 text-start">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {currentUser.fullName || currentUser.username}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        @{currentUser.username}
                      </p>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onNavigate('profile');
                      }}
                      className="w-full px-3.5 py-2 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                    >
                      <UserIcon className="w-4 h-4 text-slate-500" />
                      <span>{t.profile || 'View Profile'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onNavigate('participated');
                      }}
                      className="w-full px-3.5 py-2 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Gavel className="w-4 h-4 text-slate-500" />
                      <span>Participated</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onNavigate('settings');
                      }}
                      className="w-full px-3.5 py-2 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                    >
                      <SettingsIcon className="w-4 h-4 text-slate-500" />
                      <span>{t.settings || 'Settings'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onNavigate('support');
                      }}
                      className="w-full px-3.5 py-2 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5 cursor-pointer"
                    >
                      <HelpCircle className="w-4 h-4 text-slate-500" />
                      <span>{t.helpSupport || 'Help & Support'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        if (onOpenVerification) onOpenVerification();
                        else onNavigate('settings');
                      }}
                      className="w-full px-3.5 py-2 text-start text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center justify-between cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <ShieldCheck
                          className={`w-4 h-4 ${
                            currentUser.isVerified ? 'text-emerald-600' : 'text-slate-500'
                          }`}
                        />
                        <span>{t.verifyAccount || 'Identity Verification'}</span>
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          currentUser.isVerified ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {currentUser.isVerified ? 'Verified' : 'Pending'}
                      </span>
                    </button>

                    {isStaff && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onNavigate('admin');
                        }}
                        className="w-full px-3.5 py-2 text-start text-sm font-medium text-slate-900 hover:bg-slate-50 flex items-center gap-2.5 border-t border-slate-100 mt-1 pt-2 cursor-pointer"
                      >
                        <LayoutDashboard className="w-4 h-4 text-slate-600" />
                        <span>Admin Panel</span>
                      </button>
                    )}

                    {onLogout && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onLogout();
                        }}
                        className="w-full px-3.5 py-2 text-start text-sm text-red-600 hover:bg-red-50 flex items-center gap-2.5 border-t border-slate-100 mt-1 pt-2 cursor-pointer"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>{t.logOut || 'Sign Out'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('auth')}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>
    </>
  );
};