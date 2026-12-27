import { useEffect, useState } from 'react';
import { apiFetch, fmtDate, type AdminSession, type AdminUserSummary } from '../api';

interface GiftItem {
  item_type: 'badge' | 'entitlement';
  item_id: string;
  name: string;
  category: string;
  description: string;
  color: string;
  svg: string | null;
  owner_only?: boolean;
}

interface GiftHistoryRow {
  giftId: string;
  recipientUsername: string;
  recipientUserId: string;
  adminUsername: string;
  itemName: string;
  itemType: string;
  message: string | null;
  createdAt: string;
}

export function GiftsView({
  initialRecipient,
  session,
}: {
  initialRecipient?: { id: string; username: string } | null;
  session: AdminSession;
}) {
  const isOwner = session.role === 'owner';
  const [catalog, setCatalog] = useState<GiftItem[]>([]);
  const [history, setHistory] = useState<GiftHistoryRow[]>([]);
  const [searchQ, setSearchQ] = useState(initialRecipient?.username ?? '');
  const [candidates, setCandidates] = useState<AdminUserSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<{ id: string; username: string } | null>(initialRecipient ?? null);
  const [selectedItem, setSelectedItem] = useState<GiftItem | null>(null);
  const [message, setMessage] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const [c, h] = await Promise.all([
        apiFetch<{ items: GiftItem[] }>('/api/v1/sync/admin/v2/gifts/catalog'),
        apiFetch<{ gifts: GiftHistoryRow[] }>('/api/v1/sync/admin/v2/gifts/history'),
      ]);
      setCatalog(c.items);
      setHistory(h.gifts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load gift catalog.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const searchUsers = async () => {
    if (!searchQ.trim()) return;
    try {
      const res = await apiFetch<{ accounts: AdminUserSummary[] }>(
        `/api/v1/sync/admin/v2/accounts?q=${encodeURIComponent(searchQ.trim())}&limit=8`,
      );
      setCandidates(res.accounts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Account lookup failed.');
    }
  };

  const confirmGrant = async () => {
    if (!selectedUser || !selectedItem) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/v1/sync/admin/v2/gifts', {
        method: 'POST',
        body: JSON.stringify({
          recipient_user_id: selectedUser.id,
          item_type: selectedItem.item_type,
          item_id: selectedItem.item_id,
          message: message.trim() || undefined,
          idempotency_key: `${selectedUser.id}:${selectedItem.item_id}:${Date.now()}`,
        }),
      });
      setNotice(`Granted "${selectedItem.name}" to @${selectedUser.username} and sent in-app notification.`);
      setConfirmOpen(false);
      setMessage('');
      setSelectedItem(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Grant failed.');
      setConfirmOpen(false);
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
          <h3 style={{ margin: 0, fontSize: 15 }}>1. Select Recipient Account</h3>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="Username or exact account ID…"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void searchUsers()}
            />
            <button className="btn" onClick={() => void searchUsers()}>Find</button>
          </div>
          {selectedUser && (
            <div className="alert alertSuccess">
              Selected recipient: <strong>@{selectedUser.username}</strong> (<span className="mono">{selectedUser.id}</span>)
            </div>
          )}
          {candidates.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {candidates.map((u) => (
                <button
                  key={u.id}
                  className="btn between"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setSelectedUser({ id: u.id, username: u.username });
                    setCandidates([]);
                  }}
                >
                  <span>{u.global_name || u.username} (@{u.username})</span>
                  <span className="mono dim">{u.id}</span>
                </button>
              ))}
            </div>
          )}

          <div className="field" style={{ marginTop: 8 }}>
            <label className="label">Optional Gift Message</label>
            <textarea
              className="textarea"
              value={message}
              maxLength={280}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Shown in the recipient's SYNC notification…"
            />
          </div>

          <button
            className="btn btnPrimary"
            disabled={!selectedUser || !selectedItem}
            onClick={() => setConfirmOpen(true)}
          >
            {selectedItem ? `Review & Gift ${selectedItem.name}` : 'Select an item to gift'}
          </button>
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>2. Choose Real SYNC Item ({catalog.length})</h3>
          <div style={{ maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {catalog.map((item) => {
              const active = selectedItem?.item_id === item.item_id;
              const locked = Boolean(item.owner_only && !isOwner);
              return (
                <button
                  key={`${item.item_type}:${item.item_id}`}
                  className="btn between"
                  disabled={locked}
                  title={locked ? 'Only the verified SYNC Owner can grant this privileged badge.' : undefined}
                  style={{
                    width: '100%',
                    height: 'auto',
                    padding: '10px 12px',
                    textAlign: 'left',
                    borderColor: active ? 'var(--yellow)' : undefined,
                    background: active ? 'var(--yellow-soft)' : undefined,
                    opacity: locked ? 0.55 : 1,
                  }}
                  onClick={() => !locked && setSelectedItem(item)}
                >
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    {item.svg ? (
                      <span style={{ width: 26, height: 26, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: item.svg }} />
                    ) : (
                      <span className="pill pillYellow">VIP</span>
                    )}
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 13 }}>
                        {item.name}{' '}
                        {item.owner_only && <span className="pill pillYellow">Owner-Only</span>}
                      </div>
                      <div className="dim" style={{ fontSize: 11.5, fontWeight: 500 }}>{item.category} • {item.description}</div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Gift History ({history.length})</h3>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Recipient</th>
              <th>Granted By</th>
              <th>Message</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {history.length === 0 ? (
              <tr><td colSpan={5} className="muted">No gifts granted yet.</td></tr>
            ) : (
              history.map((g) => (
                <tr key={g.giftId}>
                  <td><strong>{g.itemName}</strong> <span className="pill">{g.itemType}</span></td>
                  <td>@{g.recipientUsername}</td>
                  <td className="muted">{g.adminUsername}</td>
                  <td className="muted">{g.message || '—'}</td>
                  <td className="dim">{fmtDate(g.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {confirmOpen && selectedUser && selectedItem && (
        <div className="modalBackdrop" onClick={() => setConfirmOpen(false)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Confirm Gift Grant</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
              Grant <strong>{selectedItem.name}</strong> ({selectedItem.item_type}) to <strong>@{selectedUser.username}</strong>?
              This updates the real user record, prevents duplicates, notifies the recipient, and creates an audit log entry.
            </p>
            {message && <div className="card" style={{ padding: 10, fontSize: 13 }}>Message: &ldquo;{message}&rdquo;</div>}
            <div className="row">
              <button className="btn btnPrimary" disabled={busy} onClick={() => void confirmGrant()}>
                {busy ? 'Granting…' : 'Confirm & Grant'}
              </button>
              <button className="btn" onClick={() => setConfirmOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
