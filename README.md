<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./fluxer_static/marketing/branding/logo-white.svg">
    <img src="./fluxer_static/marketing/branding/logo-color.svg" alt="SYNC logo" width="360">
  </picture>
</p>

<p align="center">
  <a href="https://app.synchat.cv">
    <img src="https://img.shields.io/badge/Open%20Web%20App-app.synchat.cv-FFE600?labelColor=000000" alt="Open SYNC" /></a>
  <a href="https://synchat.cv">
    <img src="https://img.shields.io/badge/Website-synchat.cv-FFFFFF?labelColor=000000" alt="SYNC Website" /></a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-AGPLv3-000000" alt="AGPLv3 License" /></a>
</p>

# SYNC

SYNC is a fast, modern communication platform built for friends, groups, and communities by **GIGABOIZ**.

## Applications

- **Web App:** [https://app.synchat.cv](https://app.synchat.cv)
- **Windows Desktop:** `sync_desktop/` (Electron + custom black & yellow WPF installer, `sync://` deep links)
- **Android Mobile:** `sync_android/` (Capacitor Android shell, high-refresh-rate rendering, `sync://` deep links)
- **Frontend:** `fluxer_app/` (React, MobX, Lingui, Rspack)
- **Backend API:** `fluxer_api/` (TypeScript, Hono, Vercel serverless runtime via `api/server.mjs`)

## Development

```sh
# Install dependencies
pnpm install

# Build web app
pnpm --filter fluxer_app build

# Build serverless API bundle for Vercel
pnpm --filter fluxer_api build:vercel
```

## Deep Links

SYNC desktop and mobile clients register the `sync://` protocol scheme (for example, `sync://settings/user?tab=privacy_safety&section=data-export`).

## Support & Security

- Contact: [teamgigaboiz@gmail.com](mailto:teamgigaboiz@gmail.com)
- Production deployment: Vercel (`sync-app`, serving `app.synchat.cv`)

## License & Attribution

SYNC is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE).
See [./LICENSE](./LICENSE) and third-party license notices for required upstream attributions (this codebase includes AGPL-3.0 components derived from Fluxer Platform AB).
