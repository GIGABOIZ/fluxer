import { useEffect, useState } from 'react';
import { apiFetch } from '../api';

interface ProviderStatus {
  id: string;
  name: string;
  category: string;
  availability: 'available' | 'awaiting_credentials' | 'unsupported_no_public_api';
  configured: boolean;
  missing_env: string[];
  requires_approval: boolean;
  unsupported_reason: string | null;
  callback_url: string | null;
  docs_note: string;
  linked_accounts_count: number;
}

export function ConnectionsView() {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    void apiFetch<{ providers: ProviderStatus[] }>('/api/v1/sync/admin/v2/connections/status')
      .then((r) => setProviders(r.providers))
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load connections status.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="card muted">Checking integration provider status…</div>;
  if (error) return <div className="alert alertError">{error}</div>;

  return (
    <>
      <div className="kpiGrid">
        <div className="kpiCard">
          <span className="kpiLabel">Live Now</span>
          <span className="kpiValue kpiYellow">{providers.filter((p) => p.availability === 'available').length}</span>
        </div>
        <div className="kpiCard">
          <span className="kpiLabel">Awaiting Credentials</span>
          <span className="kpiValue">{providers.filter((p) => p.availability === 'awaiting_credentials').length}</span>
        </div>
        <div className="kpiCard">
          <span className="kpiLabel">No Public API</span>
          <span className="kpiValue">{providers.filter((p) => p.availability === 'unsupported_no_public_api').length}</span>
        </div>
        <div className="kpiCard">
          <span className="kpiLabel">Total Linked Accounts</span>
          <span className="kpiValue">{providers.reduce((sum, p) => sum + p.linked_accounts_count, 0)}</span>
        </div>
      </div>

      <div className="card tableWrap" style={{ padding: 0 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Category</th>
              <th>Status</th>
              <th>Linked</th>
              <th>Missing Env / Notes</th>
              <th>Callback URL</th>
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id}>
                <td><strong>{p.name}</strong></td>
                <td className="muted" style={{ textTransform: 'capitalize' }}>{p.category}</td>
                <td>
                  {p.availability === 'available' ? (
                    <span className="pill pillGreen">Live</span>
                  ) : p.availability === 'unsupported_no_public_api' ? (
                    <span className="pill">No public API</span>
                  ) : (
                    <span className="pill pillAmber">{p.requires_approval ? 'Approval req.' : 'Awaiting creds'}</span>
                  )}
                </td>
                <td>{p.linked_accounts_count}</td>
                <td style={{ fontSize: 12 }}>
                  {p.missing_env.length > 0 ? (
                    <span className="mono" style={{ color: 'var(--yellow)' }}>{p.missing_env.join(', ')}</span>
                  ) : (
                    <span className="muted">{p.unsupported_reason || p.docs_note}</span>
                  )}
                </td>
                <td>
                  {p.callback_url ? (
                    <button
                      className="btn btnSm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(p.callback_url!);
                        setCopied(p.id);
                        setTimeout(() => setCopied(null), 1500);
                      }}
                    >
                      {copied === p.id ? 'Copied' : 'Copy URI'}
                    </button>
                  ) : (
                    <span className="dim">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
