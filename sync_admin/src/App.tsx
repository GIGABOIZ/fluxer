import { useEffect, useState, type FormEvent } from 'react';
import {
  apiFetch,
  canPerm,
  completeMfaLogin,
  getStoredToken,
  loginStaff,
  logoutStaff,
  resolveMediaUrl,
  setStoredToken,
  type AdminSession,
} from './api';
import {
  IconAward,
  IconCoins,
  IconFileText,
  IconGift,
  IconGlobe,
  IconInbox,
  IconLayout,
  IconLink,
  IconLogOut,
  IconMegaphone,
  IconMenu,
  IconSettings,
  IconShield,
  IconUser,
  IconUsers,
  IconX,
  SyncBoltMark,
} from './components/Icons';
import { AccountDetailView } from './views/AccountDetailView';
import { AccountsView } from './views/AccountsView';
import { AdminSettingsView, AuditLogsView } from './views/AuditAndSettingsView';
import { BadgesView } from './views/BadgesView';
import { BroadcastView } from './views/BroadcastView';
import { CommunitiesView } from './views/CommunitiesView';
import { ConnectionsView } from './views/ConnectionsView';
import { GiftsView } from './views/GiftsView';
import { OverviewView } from './views/OverviewView';
import { ReportsView } from './views/ReportsView';
import { RewardsView } from './views/RewardsView';

type TabKey =
  | 'overview'
  | 'community_requests'
  | 'communities'
  | 'accounts'
  | 'account_detail'
  | 'badges'
  | 'gifts'
  | 'rewards'
  | 'broadcast'
  | 'reports'
  | 'connections'
  | 'audit'
  | 'settings';

const NAV_ITEMS: Array<{ id: TabKey; label: string; icon: typeof IconLayout; perm?: string }> = [
  { id: 'overview', label: 'Overview', icon: IconLayout, perm: 'dashboard:view' },
  { id: 'community_requests', label: 'Community Requests', icon: IconInbox, perm: 'discovery:review' },
  { id: 'communities', label: 'Communities', icon: IconGlobe, perm: 'discovery:review' },
  { id: 'accounts', label: 'Accounts', icon: IconUsers, perm: 'accounts:view_basic' },
  { id: 'account_detail', label: 'Account Details', icon: IconUser, perm: 'accounts:view_full' },
  { id: 'badges', label: 'Badge Management', icon: IconAward, perm: 'badges:manage' },
  { id: 'gifts', label: 'Gifts & Entitlements', icon: IconGift, perm: 'gifts:grant' },
  { id: 'rewards', label: 'Uranium & Rewards', icon: IconCoins, perm: 'rewards:manage' },
  { id: 'broadcast', label: 'Syncia Broadcast', icon: IconMegaphone, perm: 'broadcast:send' },
  { id: 'reports', label: 'Reports & Moderation', icon: IconShield, perm: 'reports:view' },
  { id: 'connections', label: 'Connections Status', icon: IconLink, perm: 'connections:view' },
  { id: 'audit', label: 'Audit Logs', icon: IconFileText, perm: 'audit:view' },
  { id: 'settings', label: 'Admin Settings', icon: IconSettings },
];

export default function App() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [booting, setBooting] = useState(true);
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [mfaTicket, setMfaTicket] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  const [tab, setTab] = useState<TabKey>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [badgeTargetUserId, setBadgeTargetUserId] = useState<string | null>(null);
  const [giftTarget, setGiftTarget] = useState<{ id: string; username: string } | null>(null);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    apiFetch<AdminSession>('/api/v1/sync/admin/v2/me')
      .then((s) => setSession(s))
      .catch(() => setStoredToken(null))
      .finally(() => setBooting(false));
  }, []);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    setAuthError(null);
    try {
      if (mfaTicket) {
        const s = await completeMfaLogin(mfaTicket, mfaCode);
        setSession(s);
        setMfaTicket(null);
        setMfaCode('');
        setPassword('');
        return;
      }
      const res = await loginStaff(loginId, password);
      if (res.kind === 'mfa_required') {
        setMfaTicket(res.ticket);
        setMfaCode('');
        return;
      }
      setSession(res.session);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = async () => {
    await logoutStaff();
    setSession(null);
    setTab('overview');
  };

  const openAccount = (userId: string) => {
    setSelectedUserId(userId);
    setTab('account_detail');
    setMobileNavOpen(false);
  };

  if (booting) {
    return (
      <div className="loginPage">
        <div className="muted">Connecting to SYNC Admin API…</div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="loginPage">
        <form className="loginCard" onSubmit={handleLogin}>
          <div className="row" style={{ gap: 12 }}>
            <span className="brandMark"><SyncBoltMark size={20} /></span>
            <div>
              <div className="brandTitle" style={{ fontSize: 18 }}>SYNC ADMIN</div>
              <div className="brandSub">Authorized Staff Portal</div>
            </div>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Sign in with an authorized SYNC staff account. Role permissions are enforced server-side. No public registration is available.
          </p>
          {authError && <div className="alert alertError">{authError}</div>}
          {mfaTicket ? (
            <>
              <div className="field">
                <label className="label" htmlFor="admin-mfa">Two-Factor Code (6-digit Authenticator Code)</label>
                <input
                  id="admin-mfa"
                  className="input mono"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <button type="submit" className="btn btnPrimary" disabled={signingIn}>
                {signingIn ? 'Verifying 2FA…' : 'Verify Code & Sign In'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMfaTicket(null);
                  setMfaCode('');
                  setAuthError(null);
                }}
              >
                Back to Password
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <label className="label" htmlFor="admin-login">Username or Email</label>
                <input id="admin-login" className="input" autoComplete="username" value={loginId} onChange={(e) => setLoginId(e.target.value)} required />
              </div>
              <div className="field">
                <label className="label" htmlFor="admin-pw">Password</label>
                <input id="admin-pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>
              <button type="submit" className="btn btnPrimary" disabled={signingIn}>
                {signingIn ? 'Verifying Staff Access…' : 'Sign In to Admin Portal'}
              </button>
            </>
          )}
        </form>
      </div>
    );
  }

  const visibleNav = NAV_ITEMS.filter((n) => !n.perm || canPerm(session, n.perm));
  const currentTitle = NAV_ITEMS.find((n) => n.id === tab)?.label ?? 'SYNC Admin';
  const selfAvatar = resolveMediaUrl(session.user.avatar_url);

  return (
    <div className="shell">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebarOpen' : ''}`}>
        <div className="between" style={{ paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
          <div className="row" style={{ gap: 10 }}>
            <span className="brandMark"><SyncBoltMark size={18} /></span>
            <div>
              <div className="brandTitle">SYNC</div>
              <div className="brandSub">Admin Portal</div>
            </div>
          </div>
          <button className="mobileMenuBtn" aria-label="Close menu" onClick={() => setMobileNavOpen(false)}>
            <IconX size={18} />
          </button>
        </div>

        <nav className="navList" aria-label="Admin sections">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`navItem ${tab === item.id ? 'navItemActive' : ''}`}
                onClick={() => {
                  setTab(item.id);
                  setMobileNavOpen(false);
                }}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebarFooter">
          <div className="staffChip">
            {selfAvatar ? <img src={selfAvatar} alt="" className="avatarCircle" /> : <span className="avatarCircle">{session.user.username.slice(0, 1).toUpperCase()}</span>}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13 }}>{session.user.username}</div>
              <div className="dim" style={{ fontSize: 11, textTransform: 'uppercase' }}>{session.role}</div>
            </div>
          </div>
          <button className="btn btnSm" onClick={() => void handleLogout()}>
            <IconLogOut size={15} /> Sign Out
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbarLeft">
            <button className="mobileMenuBtn" aria-label="Open menu" onClick={() => setMobileNavOpen(true)}>
              <IconMenu size={18} />
            </button>
            <h1 className="pageTitle">{currentTitle}</h1>
          </div>
          <span className="pill pillYellow">{session.role.toUpperCase()}</span>
        </header>

        <main className="content">
          {tab === 'overview' && <OverviewView onOpenAccount={openAccount} onNavigate={(t) => setTab(t as TabKey)} />}
          {tab === 'community_requests' && <CommunitiesView mode="requests" />}
          {tab === 'communities' && <CommunitiesView mode="directory" />}
          {tab === 'accounts' && <AccountsView onOpenAccount={openAccount} />}
          {tab === 'account_detail' && (
            selectedUserId ? (
              <AccountDetailView
                userId={selectedUserId}
                session={session}
                onBack={() => setTab('accounts')}
                onGiftUser={(id, username) => {
                  setGiftTarget({ id, username });
                  setTab('gifts');
                }}
                onManageBadges={(id) => {
                  setBadgeTargetUserId(id);
                  setTab('badges');
                }}
              />
            ) : (
              <div className="card muted">
                Select an account from the <button className="btn btnSm" onClick={() => setTab('accounts')}>Accounts directory</button> to inspect its full profile.
              </div>
            )
          )}
          {tab === 'badges' && <BadgesView session={session} initialUserId={badgeTargetUserId} />}
          {tab === 'gifts' && <GiftsView initialRecipient={giftTarget} session={session} />}
          {tab === 'rewards' && <RewardsView />}
          {tab === 'broadcast' && <BroadcastView session={session} />}
          {tab === 'reports' && <ReportsView session={session} />}
          {tab === 'connections' && <ConnectionsView />}
          {tab === 'audit' && <AuditLogsView />}
          {tab === 'settings' && <AdminSettingsView session={session} onRevokeSession={handleLogout} />}
        </main>
      </div>
    </div>
  );
}
