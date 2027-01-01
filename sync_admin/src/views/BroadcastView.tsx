import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, fmtDate, type AdminSession } from '../api';
import { IconRefresh } from '../components/Icons';

interface ShortcutDef {
  token: string;
  description: string;
}

interface BroadcastPreview {
  eligible_count: number;
  skipped_count: number;
  total_users: number;
  total_servers: number;
  direct_messages_disabled: boolean;
  max_length: number;
  shortcuts: ShortcutDef[];
}

interface AttachmentDraft {
  url: string;
  label: string;
  kind: 'image' | 'file';
}

interface PollOptionView {
  id: string;
  label: string;
  votes: number;
  percentage: number;
}

interface PollView {
  poll_id: string;
  broadcast_id: string;
  question: string;
  multi_select: boolean;
  closed: boolean;
  closes_at: string | null;
  total_voters: number;
  total_votes: number;
  options: PollOptionView[];
  created_at: string;
}

interface BroadcastRecord {
  broadcastId: string;
  status: 'sent' | 'scheduled' | 'welcome_only' | 'cancelled' | 'deleted';
  mode: 'all' | 'test' | 'scheduled' | 'welcome';
  content: string;
  gifUrl: string | null;
  attachments: AttachmentDraft[];
  pollId: string | null;
  poll: PollView | null;
  actorUsername: string;
  scheduledAt: string | null;
  sendToNewUsers: boolean;
  totalEligible: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  can_recall: boolean;
  createdAt: string;
  sentAt: string | null;
}

const DEFAULT_SHORTCUTS: ShortcutDef[] = [
  { token: '[username]', description: "Recipient's username" },
  { token: '[displayname]', description: "Recipient's display name" },
  { token: '[mention]', description: 'Mentions the recipient' },
  { token: '[userid]', description: "Recipient's account ID" },
  { token: '[date]', description: 'Current date (YYYY-MM-DD)' },
  { token: '[usercount]', description: 'Total SYNC users' },
  { token: '[servercount]', description: 'Total SYNC servers' },
];

const BAR_COLORS = ['#ffe600', '#22c55e', '#3b82f6', '#ec4899', '#a855f7', '#06b6d4'];

export function BroadcastView({ session }: { session: AdminSession }) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [preview, setPreview] = useState<BroadcastPreview | null>(null);
  const [history, setHistory] = useState<BroadcastRecord[]>([]);
  const [polls, setPolls] = useState<PollView[]>([]);
  const [content, setContent] = useState('');
  const [gifUrl, setGifUrl] = useState('');
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([]);
  const [attUrl, setAttUrl] = useState('');
  const [attLabel, setAttLabel] = useState('');
  const [attKind, setAttKind] = useState<'image' | 'file'>('image');

  const [pollEnabled, setPollEnabled] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);
  const [pollMulti, setPollMulti] = useState(false);
  const [pollClosesAt, setPollClosesAt] = useState('');

  const [sendToNewUsers, setSendToNewUsers] = useState(false);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyMode, setBusyMode] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BroadcastRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const maxLen = preview?.max_length ?? 4000;
  const trimmed = content.trim();
  const dmsDisabled = Boolean(preview?.direct_messages_disabled);
  const shortcuts = preview?.shortcuts?.length ? preview.shortcuts : DEFAULT_SHORTCUTS;

  const validPollOptions = pollOptions.map((o) => o.trim()).filter(Boolean);
  const hasValidPoll = pollEnabled && pollQuestion.trim().length > 0 && validPollOptions.length >= 2;
  const hasAnything = Boolean(trimmed || gifUrl.trim() || attachments.length > 0 || hasValidPoll);

  const renderedPreview = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return trimmed
      .replace(/\[username\]/gi, session.user.username)
      .replace(/\[displayname\]/gi, session.user.global_name || session.user.username)
      .replace(/\[mention\]/gi, `@${session.user.username}`)
      .replace(/\[userid\]/gi, session.user.id)
      .replace(/\[date\]/gi, today)
      .replace(/\[usercount\]/gi, String(preview?.total_users ?? 0))
      .replace(/\[servercount\]/gi, String(preview?.total_servers ?? 0));
  }, [trimmed, session, preview]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, h] = await Promise.all([
        apiFetch<BroadcastPreview>('/api/v1/sync/admin/v2/broadcast/preview'),
        apiFetch<{ broadcasts: BroadcastRecord[]; polls: PollView[] }>('/api/v1/sync/admin/v2/broadcast/history'),
      ]);
      setPreview(p);
      setHistory(h.broadcasts);
      setPolls(h.polls ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load Syncia broadcast status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const insertShortcut = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setContent((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${token}`);
      return;
    }
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const next = `${content.slice(0, start)}${token}${content.slice(end)}`;
    setContent(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const addAttachment = () => {
    const url = attUrl.trim();
    if (!url) return;
    if (attachments.length >= 5) return;
    setAttachments([...attachments, { url, label: attLabel.trim() || (attKind === 'image' ? 'Image' : 'File'), kind: attKind }]);
    setAttUrl('');
    setAttLabel('');
  };

  const resetComposer = () => {
    setContent('');
    setGifUrl('');
    setAttachments([]);
    setPollEnabled(false);
    setPollQuestion('');
    setPollOptions(['', '']);
    setPollMulti(false);
    setPollClosesAt('');
    setScheduleEnabled(false);
    setScheduledAt('');
    setSendToNewUsers(false);
  };

  const submitBroadcast = async (mode: 'test' | 'all' | 'scheduled' | 'welcome') => {
    if (!hasAnything) return;
    setBusyMode(mode);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        content: trimmed,
        mode,
        confirm_all: mode === 'all',
        send_to_new_users: sendToNewUsers || mode === 'welcome',
        idempotency_key: `${session.user.id}:${mode}:${Date.now()}`,
      };
      if (gifUrl.trim()) payload.gif_url = gifUrl.trim();
      if (attachments.length > 0) payload.attachments = attachments;
      if (hasValidPoll) {
        payload.poll = {
          question: pollQuestion.trim(),
          options: validPollOptions,
          multi_select: pollMulti,
          closes_at: pollClosesAt ? new Date(pollClosesAt).toISOString() : undefined,
        };
      }
      if (mode === 'scheduled') {
        payload.scheduled_at = new Date(scheduledAt).toISOString();
      }

      const res = await apiFetch<{ ok: boolean; broadcast: BroadcastRecord }>(
        '/api/v1/sync/admin/v2/broadcast',
        {
          method: 'POST',
          signal: AbortSignal.timeout(120_000),
          body: JSON.stringify(payload),
        },
      );
      const b = res.broadcast;
      if (mode === 'test') {
        setNotice(`Test DM sent from Syncia to @${session.user.username}.`);
      } else if (mode === 'scheduled') {
        setNotice(`Scheduled Syncia DM for ${fmtDate(b.scheduledAt)}.`);
        resetComposer();
      } else if (mode === 'welcome') {
        setNotice('Saved as Welcome message — every new upcoming user will receive it on first login.');
        resetComposer();
      } else {
        setNotice(`Syncia broadcast complete — Sent: ${b.sentCount} • Skipped: ${b.skippedCount} • Failed: ${b.failedCount}.`);
        resetComposer();
        setConfirmOpen(false);
        setConfirmChecked(false);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Syncia broadcast request failed.');
      setConfirmOpen(false);
      setConfirmChecked(false);
    } finally {
      setBusyMode(null);
    }
  };

  const toggleWelcome = async (b: BroadcastRecord) => {
    setBusyMode(`welcome:${b.broadcastId}`);
    setError(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/broadcast/${encodeURIComponent(b.broadcastId)}/welcome`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !b.sendToNewUsers }),
      });
      setNotice(!b.sendToNewUsers ? 'New upcoming users will now receive this message on first login.' : 'Disabled welcome replay for this message.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update welcome setting.');
    } finally {
      setBusyMode(null);
    }
  };

  const sendScheduledNow = async (broadcastId: string) => {
    setBusyMode(`send:${broadcastId}`);
    setError(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/broadcast/${encodeURIComponent(broadcastId)}/send-now`, {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
      });
      setNotice('Scheduled message sent immediately.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to send scheduled message.');
    } finally {
      setBusyMode(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusyMode(`del:${deleteTarget.broadcastId}`);
    setError(null);
    try {
      const res = await apiFetch<{ deleted_messages_count: number; failed_deletes_count: number }>(
        `/api/v1/sync/admin/v2/broadcast/${encodeURIComponent(deleteTarget.broadcastId)}?recall=true`,
        { method: 'DELETE' },
      );
      setNotice(
        deleteTarget.status === 'scheduled'
          ? 'Scheduled broadcast cancelled.'
          : `Deleted broadcast and recalled ${res.deleted_messages_count} sent DM(s) (${res.failed_deletes_count} failed).`,
      );
      setDeleteTarget(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete broadcast.');
      setDeleteTarget(null);
    } finally {
      setBusyMode(null);
    }
  };

  const togglePollClosed = async (poll: PollView) => {
    setBusyMode(`poll:${poll.poll_id}`);
    setError(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/broadcast/polls/${encodeURIComponent(poll.poll_id)}/close`, {
        method: 'POST',
        body: JSON.stringify({ closed: !poll.closed }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update poll status.');
    } finally {
      setBusyMode(null);
    }
  };

  const scheduledList = history.filter((b) => b.status === 'scheduled');

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}
      {dmsDisabled && (
        <div className="alert alertError">
          Direct messages are currently disabled on this SYNC instance. Enable direct messages before sending Syncia broadcasts.
        </div>
      )}

      <div className="twoCol">
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="between">
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>Syncia DM Studio</h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                Send announcements, welcome messages for new users, scheduled DMs, GIFs, attachments, and live polls from <strong>Syncia</strong>.
              </p>
            </div>
            <button className="btn btnSm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} /> Refresh
            </button>
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="pill pillYellow">
              {loading ? 'Counting…' : `${preview?.eligible_count ?? 0} eligible`}
            </span>
            <span className="pill">{loading ? '—' : `${preview?.total_users ?? 0} total users`}</span>
            <span className="pill">{loading ? '—' : `${preview?.total_servers ?? 0} servers`}</span>
          </div>

          {/* Shortcuts */}
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Insert Shortcut</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {shortcuts.map((s) => (
                <button
                  key={s.token}
                  type="button"
                  title={s.description}
                  className="btn btnSm mono"
                  style={{ fontSize: 11 }}
                  onClick={() => insertShortcut(s.token)}
                >
                  {s.token}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="between">
              <label className="label" htmlFor="syncia-msg">Message Content</label>
              <span className="dim mono" style={{ fontSize: 11.5 }}>{content.length} / {maxLen}</span>
            </div>
            <textarea
              ref={textareaRef}
              id="syncia-msg"
              className="textarea"
              style={{ minHeight: 130, resize: 'vertical' }}
              maxLength={maxLen}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Hey [displayname]! Welcome to SYNC 💜"
            />
          </div>

          {/* GIF URL */}
          <div className="field">
            <label className="label" htmlFor="syncia-gif">GIF URL (optional)</label>
            <input
              id="syncia-gif"
              className="input"
              placeholder="https://…/welcome.gif"
              value={gifUrl}
              onChange={(e) => setGifUrl(e.target.value)}
            />
          </div>

          {/* Attachments */}
          <div className="card" style={{ background: '#070709', padding: 12, gap: 8, display: 'flex', flexDirection: 'column' }}>
            <div className="label">Attachments ({attachments.length}/5)</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <select className="select" style={{ width: 92 }} value={attKind} onChange={(e) => setAttKind(e.target.value as 'image' | 'file')}>
                <option value="image">Image</option>
                <option value="file">File</option>
              </select>
              <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="https://… file or image URL" value={attUrl} onChange={(e) => setAttUrl(e.target.value)} />
              <input className="input" style={{ width: 120 }} placeholder="Label" value={attLabel} onChange={(e) => setAttLabel(e.target.value)} />
              <button type="button" className="btn btnSm" onClick={addAttachment} disabled={!attUrl.trim() || attachments.length >= 5}>Add</button>
            </div>
            {attachments.map((a, i) => (
              <div key={`${a.url}-${i}`} className="between" style={{ fontSize: 12 }}>
                <span className="mono dim">[{a.kind}] {a.label} — {a.url.slice(0, 42)}</span>
                <button type="button" className="btn btnSm btnDanger" onClick={() => setAttachments(attachments.filter((_, idx) => idx !== i))}>Remove</button>
              </div>
            ))}
          </div>

          {/* Poll Builder */}
          <div className="card" style={{ background: '#070709', padding: 12, gap: 8, display: 'flex', flexDirection: 'column' }}>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={pollEnabled} onChange={(e) => setPollEnabled(e.target.checked)} />
              <strong>Attach Interactive Poll</strong>
            </label>
            {pollEnabled && (
              <>
                <input className="input" placeholder="Poll question…" value={pollQuestion} onChange={(e) => setPollQuestion(e.target.value)} />
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="row" style={{ gap: 6 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder={`Option ${idx + 1}`}
                      value={opt}
                      onChange={(e) => {
                        const next = [...pollOptions];
                        next[idx] = e.target.value;
                        setPollOptions(next);
                      }}
                    />
                    {pollOptions.length > 2 && (
                      <button type="button" className="btn btnSm btnDanger" onClick={() => setPollOptions(pollOptions.filter((_, i) => i !== idx))}>✕</button>
                    )}
                  </div>
                ))}
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {pollOptions.length < 6 && (
                    <button type="button" className="btn btnSm" onClick={() => setPollOptions([...pollOptions, ''])}>+ Add Option</button>
                  )}
                  <label className="row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={pollMulti} onChange={(e) => setPollMulti(e.target.checked)} />
                    <span>Allow multiple choices</span>
                  </label>
                </div>
                <div className="field">
                  <label className="label">Auto-close Poll At (optional)</label>
                  <input className="input" type="datetime-local" value={pollClosesAt} onChange={(e) => setPollClosesAt(e.target.value)} />
                </div>
              </>
            )}
          </div>

          {/* Automation Options */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={sendToNewUsers} onChange={(e) => setSendToNewUsers(e.target.checked)} />
              <span>Automatically send to every new upcoming user on their first login</span>
            </label>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={scheduleEnabled} onChange={(e) => setScheduleEnabled(e.target.checked)} />
              <span>Schedule this message for later</span>
            </label>
            {scheduleEnabled && (
              <input className="input" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
            )}
          </div>

          {/* Action Buttons */}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" disabled={!hasAnything || busyMode !== null || dmsDisabled} onClick={() => void submitBroadcast('test')}>
              {busyMode === 'test' ? 'Sending Test…' : `Test DM to @${session.user.username}`}
            </button>
            {scheduleEnabled ? (
              <button className="btn btnPrimary" disabled={!hasAnything || !scheduledAt || busyMode !== null} onClick={() => void submitBroadcast('scheduled')}>
                {busyMode === 'scheduled' ? 'Scheduling…' : 'Schedule Broadcast'}
              </button>
            ) : (
              <>
                <button className="btn" disabled={!hasAnything || busyMode !== null} onClick={() => void submitBroadcast('welcome')}>
                  {busyMode === 'welcome' ? 'Saving…' : 'Save as Welcome Only'}
                </button>
                <button
                  className="btn btnPrimary"
                  disabled={!hasAnything || busyMode !== null || dmsDisabled || (preview?.eligible_count ?? 0) === 0}
                  onClick={() => {
                    setConfirmChecked(false);
                    setConfirmOpen(true);
                  }}
                >
                  {busyMode === 'all' ? 'Sending…' : `Broadcast to All (${preview?.eligible_count ?? 0})`}
                </button>
              </>
            )}
          </div>
        </section>

        {/* Live Preview */}
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Live Syncia DM Preview</h3>
          <div style={{ background: '#09090d', border: '1px solid var(--border-strong)', borderRadius: 12, padding: 16, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <div className="avatarCircle" style={{ width: 40, height: 40, flexShrink: 0, background: 'linear-gradient(135deg, #8b5cf6, #ec4899)', color: '#fff', fontWeight: 900 }}>S</div>
            <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row" style={{ gap: 6 }}>
                <strong style={{ fontSize: 14 }}>Syncia</strong>
                <span className="pill pillYellow" style={{ fontSize: 10, padding: '2px 6px' }}>SYSTEM</span>
                <span className="dim" style={{ fontSize: 11.5 }}>Today</span>
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: renderedPreview ? 'var(--text)' : 'var(--text-dim)' }}>
                {renderedPreview || 'Message preview with resolved shortcuts will appear here…'}
              </div>
              {gifUrl.trim() && (
                <img src={gifUrl.trim()} alt="GIF preview" style={{ maxWidth: '100%', maxHeight: 180, borderRadius: 8, objectFit: 'cover' }} />
              )}
              {attachments.map((a, i) => (
                <div key={i} className="pill" style={{ width: 'fit-content' }}>
                  {a.kind === 'image' ? 'IMG' : 'FILE'}: {a.label}
                </div>
              ))}
              {hasValidPoll && (
                <div style={{ background: '#111118', border: '1px solid var(--border-strong)', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="pill pillYellow" style={{ fontSize: 9.5, width: 'fit-content' }}>
                    {pollMulti ? 'POLL · MULTI-CHOICE' : 'POLL'}
                  </span>
                  <strong style={{ fontSize: 13 }}>{pollQuestion}</strong>
                  {validPollOptions.map((o, i) => (
                    <div key={i} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12.5 }}>{o}</div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <p className="dim" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
            Shortcuts resolve uniquely for every user. Polls render interactively inside Syncia&apos;s DM and report live results below with percentage graphs.
          </p>
        </section>
      </div>

      {/* Scheduled Queue */}
      {scheduledList.length > 0 && (
        <section className="card tableWrap" style={{ padding: 0 }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Scheduled Messages ({scheduledList.length})</h3>
          </div>
          <table className="table">
            <thead><tr><th>Scheduled For</th><th>Preview</th><th>Options</th><th>Actions</th></tr></thead>
            <tbody>
              {scheduledList.map((b) => (
                <tr key={b.broadcastId}>
                  <td className="mono">{fmtDate(b.scheduledAt)}</td>
                  <td style={{ maxWidth: 340 }}>{b.content.slice(0, 120) || (b.pollId ? '[Poll]' : '[Media]')}</td>
                  <td>{b.sendToNewUsers ? <span className="pill pillYellow">Welcome ON</span> : <span className="dim">—</span>}</td>
                  <td className="row" style={{ gap: 6 }}>
                    <button className="btn btnSm btnPrimary" disabled={busyMode !== null} onClick={() => void sendScheduledNow(b.broadcastId)}>Send Now</button>
                    <button className="btn btnSm btnDanger" disabled={busyMode !== null} onClick={() => setDeleteTarget(b)}>Cancel</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Poll Results & Graphs */}
      <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="between">
          <h3 style={{ margin: 0, fontSize: 15 }}>Syncia Poll Results &amp; Graphs ({polls.length})</h3>
          <button className="btn btnSm" onClick={() => void load()} disabled={loading}>
            <IconRefresh size={14} /> Refresh Results
          </button>
        </div>
        {polls.length === 0 ? (
          <div className="muted" style={{ fontSize: 13 }}>No Syncia polls created yet. Enable &ldquo;Attach Interactive Poll&rdquo; above to run your first poll.</div>
        ) : (
          <div className="twoCol">
            {polls.map((poll) => (
              <div key={poll.poll_id} className="card" style={{ background: '#09090d', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="between">
                  <span className={poll.closed ? 'pill pillRed' : 'pill pillGreen'}>
                    {poll.closed ? 'CLOSED' : 'LIVE'}
                  </span>
                  <button className="btn btnSm" disabled={busyMode !== null} onClick={() => void togglePollClosed(poll)}>
                    {poll.closed ? 'Reopen Poll' : 'Close Poll'}
                  </button>
                </div>
                <strong style={{ fontSize: 14 }}>{poll.question}</strong>
                <div className="dim" style={{ fontSize: 12 }}>
                  {poll.total_voters} {poll.total_voters === 1 ? 'voter' : 'voters'} · {poll.total_votes} total votes · Created {fmtDate(poll.created_at)}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {poll.options.map((opt, idx) => {
                    const color = BAR_COLORS[idx % BAR_COLORS.length];
                    return (
                      <div key={opt.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div className="between" style={{ fontSize: 12.5 }}>
                          <span>{opt.label}</span>
                          <span className="mono" style={{ fontWeight: 800 }}>
                            {opt.votes} ({opt.percentage}%)
                          </span>
                        </div>
                        <div style={{ height: 10, borderRadius: 999, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                          <div
                            style={{
                              height: '100%',
                              width: `${Math.min(100, opt.percentage)}%`,
                              background: color,
                              borderRadius: 999,
                              transition: 'width 320ms ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Broadcast History */}
      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Broadcast History ({history.length})</h3>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Status</th>
              <th>Message</th>
              <th>Delivery</th>
              <th>New Users</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="muted">Loading history…</td></tr>
            ) : history.length === 0 ? (
              <tr><td colSpan={6} className="muted">No Syncia messages yet.</td></tr>
            ) : (
              history.map((b) => (
                <tr key={b.broadcastId}>
                  <td className="dim">{fmtDate(b.sentAt || b.scheduledAt || b.createdAt)}</td>
                  <td>
                    <span className={b.status === 'deleted' || b.status === 'cancelled' ? 'pill pillRed' : b.status === 'scheduled' ? 'pill pillAmber' : 'pill pillYellow'}>
                      {b.status.replace('_', ' ').toUpperCase()}
                    </span>
                  </td>
                  <td style={{ maxWidth: 300, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {b.content ? (b.content.length > 140 ? `${b.content.slice(0, 140)}…` : b.content) : '[Media / Poll]'}
                    {b.pollId && <div style={{ marginTop: 4 }}><span className="pill">Poll</span></div>}
                    {b.gifUrl && <div style={{ marginTop: 4 }}><span className="pill">GIF</span></div>}
                    {b.attachments.length > 0 && <div style={{ marginTop: 4 }}><span className="pill">{b.attachments.length} attachment(s)</span></div>}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    <span style={{ color: 'var(--green)' }}>{b.sentCount} sent</span>
                    {b.failedCount > 0 ? <span style={{ color: 'var(--red)' }}> • {b.failedCount} failed</span> : null}
                  </td>
                  <td>
                    {b.status !== 'deleted' && b.status !== 'cancelled' ? (
                      <button
                        className={`btn btnSm ${b.sendToNewUsers ? 'btnPrimary' : ''}`}
                        disabled={busyMode !== null}
                        onClick={() => void toggleWelcome(b)}
                      >
                        {b.sendToNewUsers ? 'Welcome ON' : 'Welcome OFF'}
                      </button>
                    ) : (
                      <span className="dim">—</span>
                    )}
                  </td>
                  <td>
                    {b.status !== 'deleted' && b.status !== 'cancelled' ? (
                      <button className="btn btnSm btnDanger" disabled={busyMode !== null} onClick={() => setDeleteTarget(b)}>
                        {b.can_recall ? 'Delete & Recall' : 'Delete'}
                      </button>
                    ) : (
                      <span className="dim">Removed</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {/* Confirm Global Broadcast */}
      {confirmOpen && (
        <div className="modalBackdrop" onClick={() => busyMode === null && setConfirmOpen(false)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Confirm Global Syncia DM</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
              Syncia will send this message to <strong>{preview?.eligible_count ?? 0}</strong> eligible users
              {sendToNewUsers ? ' and also to every new upcoming user on their first login.' : '.'}
            </p>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={confirmChecked} onChange={(e) => setConfirmChecked(e.target.checked)} />
              <span>I confirm sending this global Syncia DM.</span>
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn" disabled={busyMode !== null} onClick={() => setConfirmOpen(false)}>Cancel</button>
              <button className="btn btnPrimary" disabled={!confirmChecked || busyMode !== null} onClick={() => void submitBroadcast('all')}>
                {busyMode === 'all' ? 'Sending…' : 'Send Broadcast Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete & Recall */}
      {deleteTarget && (
        <div className="modalBackdrop" onClick={() => busyMode === null && setDeleteTarget(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>
              {deleteTarget.status === 'scheduled' ? 'Cancel Scheduled Broadcast?' : 'Delete & Recall Sent Messages?'}
            </h3>
            <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
              {deleteTarget.status === 'scheduled'
                ? 'This scheduled broadcast will be cancelled and will not be sent.'
                : `This will remove the broadcast record, disable welcome replay, close any attached poll, and recall sent DMs (${deleteTarget.sentCount} sent).`}
            </p>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn" disabled={busyMode !== null} onClick={() => setDeleteTarget(null)}>Keep</button>
              <button className="btn btnDanger" disabled={busyMode !== null} onClick={() => void confirmDelete()}>
                {busyMode?.startsWith('del:') ? 'Deleting…' : deleteTarget.status === 'scheduled' ? 'Cancel Schedule' : 'Delete & Recall'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
