# Android APK Wrapper for Oyama's HRT Tracker

This directory contains a zero-conflict Android WebView wrapper that packages the upstream `Oyama-s-HRT-Tracker` web app into an installable, signed Android APK **without modifying any upstream source files**.

## How Upstream Sync Works

- Remote `upstream` points to `https://github.com/SmirnovaOyama/Oyama-s-HRT-Tracker.git`.
- All APK packaging files live exclusively in `android/`, `scripts/build-apk.mjs`, `scripts/sync-upstream.mjs`, `scripts/sync-upstream.ps1`, and `.github/workflows/build-apk.yml`.
- Zero upstream tracked files are modified, so merging `upstream/main` is conflict-free.

## Commands

Sync with upstream and rebuild APK when upstream has new commits:
```powershell
.\scripts\sync-upstream.ps1
```

Preview pending upstream commits without modifying the repo:
```powershell
.\scripts\sync-upstream.ps1 -DryRun
```

Force rebuild APK from the current checkout:
```powershell
node scripts/build-apk.mjs
```

Output APKs are written to `dist/apk/`:
- `dist/apk/Oyama-HRT-Tracker-v<version>.apk`
- `dist/apk/Oyama-HRT-Tracker-latest.apk`
- `dist/apk/Oyama-HRT-Tracker-v<version>.apk.sha256`

## Signing Key Preservation

On first build, a persistent PKCS12 keystore is generated at `android/.keystore/release.p12` (gitignored). Keeping this file ensures future rebuilt APKs can be installed as in-place upgrades over older versions without losing local HRT records.

## Features Handled by the Wrapper

- Serves `dist/` locally over `https://appassets.androidplatform.net/` (HTTPS secure context for Web Crypto / IndexedDB / localStorage).
- Connects cloud backup/auth API calls to `VITE_API_ORIGIN` (defaults to `https://hrt.mahiro.uk`).
- Handles `<input type="file">` backup/avatar imports and `blob:` / `data:` file exports (saved to `Downloads/OyamaHRTTracker/`).
- Applies Android 15 edge-to-edge system bar, display cutout, and keyboard insets, plus dynamic status/nav bar theming.
- Handles Android back navigation and opens external links in the system browser.
