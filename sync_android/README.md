# SYNC Android (`.apk`)

This directory contains the Capacitor Android project configuration for **SYNC** (`cv.synchat.app`), connecting directly to `https://app.synchat.cv/channels/@me` (same accounts, database, messaging, voice, and gateway).

## Why the `.apk` was not compiled locally on this machine
The local Windows environment does not currently have **JDK (`java`/`javac`)**, **Gradle**, or the **Android SDK (`ANDROID_HOME`/`ANDROID_SDK_ROOT`)**. No fake `.apk` was generated.

## Option 1: Build automatically in GitHub Actions (Recommended)
1. Push this repo to GitHub (`origin/main`).
2. Open **Actions → Build SYNC Android APK → Run workflow**.
3. Download the real compiled `app-debug.apk` + `SHA256SUMS.txt` artifact.

## Option 2: Build locally (requires Android Studio / JDK 21 + Android SDK)
```powershell
cd d:\fluxer\sync_android
npm install
npx cap add android
Copy-Item android-overlays\MainActivity.java android\app\src\main\java\cv\synchat\app\MainActivity.java -Force
Copy-Item android-overlays\AndroidManifest.xml android\app\src\main\AndroidManifest.xml -Force
npx cap sync android
cd android
.\gradlew.bat assembleRelease
```

## External Credentials Required for Production
1. **Firebase Cloud Messaging (FCM):** Place your real `google-services.json` from Firebase Console into `android/app/google-services.json` (or store it in GitHub Actions secret `FIREBASE_GOOGLE_SERVICES_JSON`) so background push notifications & incoming call alerts work when the app is closed.
2. **Release Signing Keystore:** Generate a private upload keystore (`keytool -genkey -v -keystore sync-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias sync`) and keep it outside Git. Configure `signingConfigs.release` in `android/app/build.gradle`.
