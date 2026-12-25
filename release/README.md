# SYNC Desktop & Mobile Release Directory

## Windows (`release/windows/`)
- **`SYNC-Setup-1.0.0.exe`** — Custom NSIS Windows installer (install location picker, Desktop & Start Menu shortcuts, Add/Remove Programs registration, uninstall support, launch-after-finish, custom black/yellow/white SYNC wizard artwork).
- **`SYNC-Portable-1.0.0.exe`** — Standalone portable Windows executable.
- **`SHA256SUMS.txt`** — Generated SHA-256 checksums for verification.

### Windows Code Signing
Unsigned executables may trigger Windows SmartScreen warnings. To sign releases:
1. Obtain a legitimate code-signing certificate (`.pfx` or EV hardware token / Azure Trusted Signing).
2. Set `CSC_LINK` and `CSC_KEY_PASSWORD` environment variables before running `dist:win`.

*(Note: Even legitimate code signing does not guarantee every antivirus engine immediately trusts a newly published binary; reputation builds over time.)*

## Android (`release/android/`)
Not compiled locally because JDK (`java`/`javac`), Gradle, and the Android SDK are not installed on this machine. Use the included Capacitor project at `d:\fluxer\sync_android\` or run the GitHub Actions workflow `.github/workflows/build-android-apk.yml` to compile the real `.apk`.
