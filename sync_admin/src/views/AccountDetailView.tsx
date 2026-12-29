import { useEffect, useState } from 'react';
import { apiFetch, canPerm, fmtDate, resolveMediaUrl, type AdminSession, type AdminUserSummary } from '../api';

interface AccountDetail extends AdminUserSummary {
  bio: string | null;
  pronouns: string | null;
  banner_color: number | null;
  avatar_color: number | null;
  email: string | null;
  staff_role: string | null;
  badges: Array<{ id: string; name: string; category: string; description: string; svg: string; owner_only?: boolean }>;
  connected_accounts: Array<{ connection_id: string; provider_name: string; display_name: string; profile_url: string | null; verified: boolean }>;
  likes_count: number;
  friend_count: number | null;
  guilds: Array<{ id: string; name: string; icon: string | null; member_count: number; is_owner: boolean }>;
  moderation_history: Array<{ id: string; action: string; reason: string; actorUsername: string; durationHours: number | null; createdAt: string }>;
  restriction: { reason: string; byUsername: string; at: string } | null;
  gifts_received: Array<{ giftId: string; itemName: string; adminUsername: string; message: string | null; createdAt: string }>;
}

export function AccountDetailView({
  userId,
  session,
  onBack,
  onGiftUser,
  onManageBadges,
}: {
  userId: string;
  session: AdminSession;
  onBack: () => void;
  onGiftUser: (id: string, username: string) => void;
  onManageBadges: (id: string) => void;
}) {
  const [account, setAccount] = useState<AccountDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modalAction, setModalAction] = useState<null | 'warn' | 'restrict' | 'unrestrict' | 'suspend' | 'restore'>(null);
  const [reason, setReason] = useState('');
  const [durationHours, setDurationHours] = useState(24);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ account: AccountDetail }>(`/api/v1/sync/admin/v2/accounts/${encodeURIComponent(userId)}`);
      setAccount(res.account);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load account profile.');
    } finally {
      setLoading(false);
    }
  };

  const toggleFlag = async (field: 'has_verified_badge' | 'has_rgb_nameplate', nextVal: boolean, label: string) => {
    if (!account) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/accounts/${encodeURIComponent(userId)}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_flags',
          reason: `${nextVal ? 'Enabled' : 'Disabled'} ${label} via Admin Portal`,
          [field]: nextVal,
        }),
      });
      setNotice(`${label} ${nextVal ? 'enabled' : 'removed'} for @${account.username}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : `Failed to update ${label}.`);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [userId]);

  const submitAction = async () => {
    if (!modalAction || reason.trim().length < 3) {
      setError('Enter a reason (at least 3 characters) for audit logs.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/accounts/${encodeURIComponent(userId)}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          action: modalAction,
          reason: reason.trim(),
          ...(modalAction === 'suspend' ? { duration_hours: durationHours } : {}),
        }),
      });
      setNotice(`Moderation action "${modalAction}" completed and audit-logged.`);
      setModalAction(null);
      setReason('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to apply action.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="card muted">Loading full account profile…</div>;
  if (!account) return <div className="alert alertError">{error || 'Account not found.'}</div>;

  const avatar = resolveMediaUrl(account.avatar_url);
  const banner = resolveMediaUrl(account.banner_url);
  const bannerBg = banner
    ? { backgroundImage: `url(${banner})` }
    : { background: account.accent_color ? `#${(account.accent_color & 0xffffff).toString(16).padStart(6, '0')}` : 'linear-gradient(120deg, #1b1b1f, #2d2600)' };

  return (
    <>
      <div className="between">
        <button className="btn btnSm" onClick={onBack}>← Back to Accounts</button>
        <div className="row">
          {canPerm(session, 'badges:manage') && (
            <button className="btn btnSm" onClick={() => onManageBadges(account.id)}>Manage Badges</button>
          )}
          {canPerm(session, 'gifts:grant') && (
            <button className="btn btnSm btnPrimary" onClick={() => onGiftUser(account.id, account.username)}>Gift Item</button>
          )}
          {canPerm(session, 'accounts:moderate') && (
            <>
              <button className="btn btnSm" onClick={() => setModalAction('warn')}>Warn</button>
              <button className="btn btnSm" onClick={() => setModalAction(account.is_restricted ? 'unrestrict' : 'restrict')}>
                {account.is_restricted ? 'Lift Restriction' : 'Restrict'}
              </button>
            </>
          )}
          {canPerm(session, 'accounts:suspend') && !account.is_founder && (
            <button className={`btn btnSm ${account.is_suspended ? 'btnSuccess' : 'btnDanger'}`} onClick={() => setModalAction(account.is_suspended ? 'restore' : 'suspend')}>
              {account.is_suspended ? 'Restore Account' : 'Suspend'}
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}

      {/* SYNC-styled complete profile card */}
      <div className="profileCard">
        <div className="profileBanner" style={bannerBg} />
        <div className="profileHeaderRow">
          <div className="row" style={{ alignItems: 'flex-end', gap: 14 }}>
            {avatar ? <img src={avatar} alt="" className="profileAvatarLg" /> : <span className="profileAvatarLg">{account.username.slice(0, 1).toUpperCase()}</span>}
            <div>
              <h2 style={{ margin: 0, fontSize: 22 }}>{account.global_name || account.username}</h2>
              <div className="muted" style={{ fontSize: 13 }}>@{account.username} {account.pronouns ? `• ${account.pronouns}` : ''}</div>
              <div className="mono dim" style={{ fontSize: 11.5 }}>{account.id}</div>
            </div>
          </div>
          <div className="row">
            {account.is_founder && <span className="pill pillYellow">Founder</span>}
            {account.staff_role && !account.is_founder && <span className="pill pillBlue">Role: {account.staff_role}</span>}
            {account.is_premium && <span className="pill pillYellow">Premium</span>}
            {account.has_verified_badge && <span className="pill pillBlue">Verified Checkmark</span>}
            {account.has_rgb_nameplate && <span className="pill pillYellow">RGB Nameplate</span>}
            {account.email_verified && <span className="pill pillGreen">Email Verified</span>}
            {account.is_suspended && <span className="pill pillRed">Suspended</span>}
            {account.is_restricted && <span className="pill pillAmber">Restricted</span>}
          </div>
        </div>

        <div style={{ padding: '0 22px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {canPerm(session, 'badges:manage') && (!account.is_founder || session.role === 'owner') && (
            <div className="card" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div className="kpiLabel" style={{ marginBottom: 2 }}>Profile Nameplate &amp; Inline Checkmark</div>
                <div className="dim" style={{ fontSize: 12 }}>
                  Toggle the blue Verified checkmark beside the nickname and the animated RGB username/glow.
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  className={`btn btnSm ${account.has_verified_badge ? 'btnDanger' : 'btnPrimary'}`}
                  disabled={busy}
                  onClick={() => void toggleFlag('has_verified_badge', !account.has_verified_badge, 'Verified Badge')}
                >
                  {account.has_verified_badge ? 'Remove Verified Badge' : 'Give Verified Badge'}
                </button>
                <button
                  className={`btn btnSm ${account.has_rgb_nameplate ? 'btnDanger' : 'btnPrimary'}`}
                  disabled={busy}
                  onClick={() => void toggleFlag('has_rgb_nameplate', !account.has_rgb_nameplate, 'RGB Nameplate')}
                >
                  {account.has_rgb_nameplate ? 'Remove RGB Nameplate' : 'Give RGB Nameplate'}
                </button>
              </div>
            </div>
          )}
          <div className="kpiGrid">
            <div className="kpiCard"><span className="kpiLabel">Likes</span><span className="kpiValue kpiYellow">{account.likes_count.toLocaleString()}</span></div>
            <div className="kpiCard"><span className="kpiLabel">Badges</span><span className="kpiValue">{account.badges.length}</span></div>
            <div className="kpiCard"><span className="kpiLabel">Servers</span><span className="kpiValue">{account.guilds.length}</span></div>
            {account.friend_count !== null && (
              <div className="kpiCard"><span className="kpiLabel">Friend Count</span><span className="kpiValue">{account.friend_count}</span></div>
            )}
          </div>

          {account.bio && (
            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 6 }}>About Me</div>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: 14, lineHeight: 1.5 }}>{account.bio}</div>
            </div>
          )}

          {account.badges.length > 0 && (
            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 10 }}>Badges ({account.badges.length})</div>
              <div className="row" style={{ gap: 10 }}>
                {account.badges.map((b) => (
                  <div key={b.id} className="pill" style={{ padding: '5px 10px', gap: 6 }} title={b.description}>
                    <span style={{ width: 18, height: 18, display: 'inline-flex' }} dangerouslySetInnerHTML={{ __html: b.svg }} />
                    <span>{b.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="twoCol">
            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 8 }}>Connected Accounts</div>
              {account.connected_accounts.length === 0 ? (
                <p className="dim" style={{ margin: 0, fontSize: 13 }}>No verified external connections.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {account.connected_accounts.map((c) => (
                    <div key={c.connection_id} className="between">
                      <div>
                        <strong>{c.provider_name}</strong> — {c.display_name}
                      </div>
                      {c.profile_url && <a href={c.profile_url} target="_blank" rel="noreferrer">Open ↗</a>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 8 }}>Account Metadata (No Secrets)</div>
              <div className="muted" style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div>Created: {fmtDate(account.created_at)}</div>
                <div>Last active: {fmtDate(account.last_active_at)}</div>
                {account.email && <div>Email: {account.email}</div>}
                {account.temp_banned_until && <div style={{ color: '#fca5a5' }}>Suspended until: {fmtDate(account.temp_banned_until)}</div>}
                <div className="dim" style={{ fontSize: 11.5 }}>Passwords, recovery kits, and OAuth tokens are never exposed.</div>
              </div>
            </div>
          </div>

          <div className="twoCol">
            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 8 }}>Server Memberships ({account.guilds.length})</div>
              {account.guilds.length === 0 ? (
                <p className="dim" style={{ margin: 0, fontSize: 13 }}>No servers found.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {account.guilds.slice(0, 20).map((g) => (
                    <div key={g.id} className="between">
                      <span>{g.name} {g.is_owner && <span className="pill pillYellow">Owner</span>}</span>
                      <span className="dim" style={{ fontSize: 12 }}>{g.member_count} members</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <div className="kpiLabel" style={{ marginBottom: 8 }}>Moderation History ({account.moderation_history.length})</div>
              {account.moderation_history.length === 0 ? (
                <p className="dim" style={{ margin: 0, fontSize: 13 }}>Clean moderation record.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {account.moderation_history.map((m) => (
                    <div key={m.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: 6 }}>
                      <div className="between">
                        <strong style={{ fontSize: 12.5 }}>{m.action.toUpperCase()}</strong>
                        <span className="dim" style={{ fontSize: 11 }}>{fmtDate(m.createdAt)}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>{m.reason} (by {m.actorUsername})</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {modalAction && (
        <div className="modalBackdrop" onClick={() => setModalAction(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Confirm: {modalAction.toUpperCase()} @{account.username}</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>This action will be permanently recorded in the SYNC audit log.</p>
            {modalAction === 'suspend' && (
              <div className="field">
                <label className="label">Suspension Duration (hours)</label>
                <input className="input" type="number" min={1} max={8760} value={durationHours} onChange={(e) => setDurationHours(Number(e.target.value) || 24)} />
              </div>
            )}
            <div className="field">
              <label className="label">Reason (required)</label>
              <textarea className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="State the moderation reason clearly…" />
            </div>
            <div className="row">
              <button className="btn btnDanger" disabled={busy} onClick={() => void submitAction()}>{busy ? 'Applying…' : 'Confirm Action'}</button>
              <button className="btn" onClick={() => setModalAction(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
