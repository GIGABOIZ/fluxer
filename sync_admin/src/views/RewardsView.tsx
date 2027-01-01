import { useEffect, useState } from 'react';
import { apiFetch, fmtDate } from '../api';
import { IconRefresh } from '../components/Icons';

type PlatformId = 'web' | 'windows_exe' | 'windows_appx' | 'android_apk' | 'linux_tar_gz';

const PLATFORMS: Array<{ id: PlatformId; label: string }> = [
  { id: 'web', label: 'Web App' },
  { id: 'windows_exe', label: 'Windows (.exe)' },
  { id: 'windows_appx', label: 'Windows (.appx)' },
  { id: 'android_apk', label: 'Android (.apk)' },
  { id: 'linux_tar_gz', label: 'Linux (.tar.gz)' },
];

interface RewardsConfig {
  adsEnabled: boolean;
  platformAdsEnabled: Record<PlatformId, boolean>;
  uraniumPerAd: number;
  dailyAdLimit: number;
  updatedAt: string;
}

interface ProviderSummary {
  id: string;
  display_name: string;
  supported_platforms: PlatformId[];
  configured: boolean;
}

interface DecorationAdminRow {
  id: string;
  name: string;
  category_label: string;
  slot: string;
  default_price_uranium: number;
  price_uranium: number;
  available: boolean;
  locked: boolean;
  rarity: string;
  owners_count: number;
}

interface TxRow {
  id: string;
  userId: string;
  type: string;
  amount: number;
  balanceAfter: number;
  description: string;
  platform: string | null;
  actorUsername: string | null;
  createdAt: string;
}

interface SuspiciousRow {
  id: string;
  at: string;
  reason: string;
  providerId: string;
  sessionId: string | null;
  userId: string | null;
  providerTransactionId: string | null;
}

export function RewardsView() {
  const [config, setConfig] = useState<RewardsConfig | null>(null);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [decorations, setDecorations] = useState<DecorationAdminRow[]>([]);
  const [transactions, setTransactions] = useState<TxRow[]>([]);
  const [suspicious, setSuspicious] = useState<SuspiciousRow[]>([]);
  const [txFilter, setTxFilter] = useState('all');

  const [adjustUserId, setAdjustUserId] = useState('');
  const [adjustType, setAdjustType] = useState<'admin_grant' | 'admin_revoke' | 'refund' | 'promo_reward'>('admin_grant');
  const [adjustAmount, setAdjustAmount] = useState('50');
  const [adjustReason, setAdjustReason] = useState('');

  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (filter = txFilter) => {
    setError(null);
    try {
      const [cfgRes, decRes, txRes, susRes] = await Promise.all([
        apiFetch<{ config: RewardsConfig; providers: ProviderSummary[] }>('/api/v1/sync/admin/v2/rewards/config'),
        apiFetch<{ decorations: DecorationAdminRow[] }>('/api/v1/sync/admin/v2/rewards/decorations'),
        apiFetch<{ transactions: TxRow[] }>(`/api/v1/sync/admin/v2/rewards/transactions?type=${encodeURIComponent(filter)}&limit=80`),
        apiFetch<{ events: SuspiciousRow[] }>('/api/v1/sync/admin/v2/rewards/suspicious?limit=60'),
      ]);
      setConfig(cfgRes.config);
      setProviders(cfgRes.providers);
      setDecorations(decRes.decorations);
      setTransactions(txRes.transactions);
      setSuspicious(susRes.events);
      const drafts: Record<string, string> = {};
      for (const d of decRes.decorations) drafts[d.id] = String(d.price_uranium);
      setPriceDrafts(drafts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load rewards administration data.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const saveConfig = async (patch: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ config: RewardsConfig }>('/api/v1/sync/admin/v2/rewards/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setConfig(res.config);
      setNotice('Rewarded ads configuration updated and audited.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update configuration.');
    } finally {
      setBusy(false);
    }
  };

  const adjustWallet = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ wallet: { balance: number }; transaction: { amount: number } }>(
        '/api/v1/sync/admin/v2/rewards/wallets/adjust',
        {
          method: 'POST',
          body: JSON.stringify({
            user_id: adjustUserId.trim(),
            type: adjustType,
            amount: Number(adjustAmount),
            reason: adjustReason.trim(),
            idempotency_key: `admin:${adjustUserId.trim()}:${Date.now()}`,
          }),
        },
      );
      setNotice(
        `Updated wallet (${res.transaction.amount >= 0 ? `+${res.transaction.amount}` : res.transaction.amount} U). New balance: ${res.wallet.balance} U.`,
      );
      setAdjustReason('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Wallet adjustment failed.');
    } finally {
      setBusy(false);
    }
  };

  const updateDecoration = async (id: string, patch: { price_uranium?: number; available?: boolean; locked?: boolean }) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/rewards/decorations/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setNotice(`Updated decoration "${id}".`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update decoration.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}

      <div className="twoCol">
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="between">
            <h3 style={{ margin: 0, fontSize: 15 }}>Rewarded Ads Configuration</h3>
            <button className="btn btnSm" onClick={() => void load()}>
              <IconRefresh size={14} /> Refresh
            </button>
          </div>
          {config && (
            <>
              <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={config.adsEnabled}
                  disabled={busy}
                  onChange={(e) => void saveConfig({ ads_enabled: e.target.checked })}
                />
                <strong>Master Switch: Enable Rewarded Ads Globally</strong>
              </label>

              <div className="row" style={{ gap: 10 }}>
                <div className="field" style={{ flex: 1 }}>
                  <label className="label">Uranium per Ad</label>
                  <input
                    className="input mono"
                    type="number"
                    min={1}
                    max={1000}
                    value={config.uraniumPerAd}
                    onChange={(e) => setConfig({ ...config, uraniumPerAd: Number(e.target.value) })}
                  />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label className="label">Daily Limit (per user)</label>
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={100}
                    value={config.dailyAdLimit}
                    onChange={(e) => setConfig({ ...config, dailyAdLimit: Number(e.target.value) })}
                  />
                </div>
              </div>

              <div>
                <div className="label" style={{ marginBottom: 6 }}>Platform Availability</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  {PLATFORMS.map((p) => (
                    <label key={p.id} className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12.5 }}>
                      <input
                        type="checkbox"
                        checked={config.platformAdsEnabled[p.id]}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            platformAdsEnabled: { ...config.platformAdsEnabled, [p.id]: e.target.checked },
                          })
                        }
                      />
                      <span>{p.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <button
                className="btn btnPrimary"
                disabled={busy}
                onClick={() =>
                  void saveConfig({
                    uranium_per_ad: config.uraniumPerAd,
                    daily_ad_limit: config.dailyAdLimit,
                    platform_ads_enabled: config.platformAdsEnabled,
                  })
                }
              >
                Save Ad Settings
              </button>
            </>
          )}
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Grant / Revoke Uranium (Audited)</h3>
          <div className="field">
            <label className="label">Target User ID</label>
            <input
              className="input mono"
              placeholder="Exact SYNC snowflake user ID"
              value={adjustUserId}
              onChange={(e) => setAdjustUserId(e.target.value)}
            />
          </div>
          <div className="row" style={{ gap: 10 }}>
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Type</label>
              <select
                className="select"
                value={adjustType}
                onChange={(e) => setAdjustType(e.target.value as typeof adjustType)}
              >
                <option value="admin_grant">Admin Grant (+)</option>
                <option value="promo_reward">Promotional Reward (+)</option>
                <option value="refund">Refund (+)</option>
                <option value="admin_revoke">Admin Revoke (−)</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="label">Amount (Uranium)</label>
              <input
                className="input mono"
                type="number"
                min={1}
                max={1000000}
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="label">Mandatory Reason (Audit Log)</label>
            <input
              className="input"
              placeholder="e.g. Support refund or launch event grant"
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
            />
          </div>
          <button
            className="btn btnPrimary"
            disabled={busy || !adjustUserId.trim() || adjustReason.trim().length < 3}
            onClick={() => void adjustWallet()}
          >
            Apply Wallet Adjustment
          </button>
        </section>
      </div>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Ad Provider Adapters (Backend Env Status)</h3>
        </div>
        <table className="table">
          <thead><tr><th>Provider</th><th>Supported Platforms</th><th>Status</th></tr></thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.display_name}</strong> <span className="mono dim">{p.id}</span></td>
                <td className="muted">{p.supported_platforms.join(', ')}</td>
                <td>
                  <span className={p.configured ? 'pill pillGreen' : 'pill pillAmber'}>
                    {p.configured ? 'Configured' : 'Awaiting Env Credentials'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Decoration Shop Manager ({decorations.length})</h3>
        </div>
        <table className="table">
          <thead><tr><th>Item</th><th>Category</th><th>Owners</th><th>Price (U)</th><th>Availability</th><th>Actions</th></tr></thead>
          <tbody>
            {decorations.map((d) => (
              <tr key={d.id}>
                <td><strong>{d.name}</strong> <span className="dim mono">{d.rarity}</span></td>
                <td className="muted">{d.category_label}</td>
                <td className="mono">{d.owners_count}</td>
                <td>
                  <input
                    className="input mono"
                    style={{ width: 82 }}
                    type="number"
                    min={0}
                    value={priceDrafts[d.id] ?? String(d.price_uranium)}
                    onChange={(e) => setPriceDrafts({ ...priceDrafts, [d.id]: e.target.value })}
                  />
                </td>
                <td>
                  <span className={!d.available ? 'pill pillRed' : d.locked ? 'pill pillAmber' : 'pill pillGreen'}>
                    {!d.available ? 'Hidden' : d.locked ? 'Locked' : 'Available'}
                  </span>
                </td>
                <td className="row" style={{ gap: 6 }}>
                  <button
                    className="btn btnSm"
                    disabled={busy}
                    onClick={() => void updateDecoration(d.id, { price_uranium: Number(priceDrafts[d.id] ?? d.price_uranium) })}
                  >
                    Save Price
                  </button>
                  <button
                    className="btn btnSm"
                    disabled={busy}
                    onClick={() => void updateDecoration(d.id, { available: !d.available })}
                  >
                    {d.available ? 'Hide' : 'Show'}
                  </button>
                  <button
                    className="btn btnSm"
                    disabled={busy}
                    onClick={() => void updateDecoration(d.id, { locked: !d.locked })}
                  >
                    {d.locked ? 'Unlock' : 'Lock'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div className="between" style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Uranium Transactions ({transactions.length})</h3>
          <select
            className="select"
            style={{ width: 180 }}
            value={txFilter}
            onChange={(e) => {
              setTxFilter(e.target.value);
              void load(e.target.value);
            }}
          >
            <option value="all">All types</option>
            <option value="ad_reward">Ad Rewards</option>
            <option value="decoration_purchase">Shop Purchases</option>
            <option value="admin_grant">Admin Grants</option>
            <option value="admin_revoke">Admin Revokes</option>
            <option value="refund">Refunds</option>
            <option value="promo_reward">Promo Rewards</option>
          </select>
        </div>
        <table className="table">
          <thead><tr><th>Date</th><th>User ID</th><th>Type</th><th>Amount</th><th>Balance</th><th>Description</th></tr></thead>
          <tbody>
            {transactions.length === 0 ? (
              <tr><td colSpan={6} className="muted">No Uranium transactions recorded yet.</td></tr>
            ) : (
              transactions.map((t) => (
                <tr key={t.id}>
                  <td className="dim">{fmtDate(t.createdAt)}</td>
                  <td className="mono">{t.userId}</td>
                  <td><span className="pill">{t.type}</span></td>
                  <td className="mono" style={{ color: t.amount >= 0 ? 'var(--green)' : 'var(--red)' }}>
                    {t.amount >= 0 ? `+${t.amount}` : t.amount} U
                  </td>
                  <td className="mono">{t.balanceAfter} U</td>
                  <td className="muted">{t.description}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Suspicious Reward Activity ({suspicious.length})</h3>
        </div>
        <table className="table">
          <thead><tr><th>Time</th><th>Reason</th><th>Provider</th><th>User ID</th><th>Session / Tx</th></tr></thead>
          <tbody>
            {suspicious.length === 0 ? (
              <tr><td colSpan={5} className="muted">No suspicious callback events logged.</td></tr>
            ) : (
              suspicious.map((s) => (
                <tr key={s.id}>
                  <td className="dim">{fmtDate(s.at)}</td>
                  <td><span className="pill pillRed">{s.reason}</span></td>
                  <td className="mono">{s.providerId}</td>
                  <td className="mono dim">{s.userId || '—'}</td>
                  <td className="mono dim">{s.providerTransactionId || s.sessionId || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
