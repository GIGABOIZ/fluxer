# SYNC Admin Portal

Standalone Vercel-hosted administration portal for **SYNC** (`https://admin.synchat.cv`).

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_SYNC_API_URL` | Yes | Production SYNC backend URL (default `https://app.synchat.cv`, no trailing slash). |

## Local Development

```bash
npm install
npm run dev
```

## Production Build

```bash
npm run build
```

## Security Model

- Staff-only login backed by `POST /api/v1/auth/login` + server-side `GET /api/v1/sync/admin/v2/me`.
- No public admin registration page.
- Session tokens are stored in `sessionStorage` and revoked server-side on logout (`POST /api/v1/sync/admin/v2/session/revoke`).
- All permissions (`owner`, `admin`, `moderator`, `reviewer`) are strictly enforced on the SYNC backend.
- Passwords, recovery kits, TOTP secrets, and OAuth tokens are never returned to the portal.
- Private DMs cannot be browsed; moderators only review captured context inside explicitly reported cases with a logged investigation reason.
