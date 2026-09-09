# Beacon example app

A minimal React Native app wired to `@beacon/sdk-react-native`, for manual on-device
verification of the SDK. This directory is **not** a full RN native project (no `ios/`/`android/`
folders) — it's the JS-side files you drop into one.

## Setup

1. Scaffold a fresh RN app anywhere outside this monorepo (or in a scratch directory):

   ```bash
   npx @react-native-community/cli init BeaconExampleApp --version 0.76.5
   ```

2. Copy these files over the freshly-scaffolded project, overwriting its generated
   `index.js`/`App.tsx`/`app.json`:

   - `index.js`
   - `App.tsx`
   - `app.json`
   - `src/` (whole directory)
   - `tsconfig.json` (if the template didn't already add one, or merge with it)

3. Install the SDK. From inside the scaffolded project:

   ```bash
   npm install @beacon/sdk-react-native
   # or, if developing against this monorepo directly, `npm link` /
   # `yarn link`/pnpm's own workspace linking against packages/sdk-react-native.
   ```

4. Follow `packages/sdk-react-native/README.md`'s "Install" section for the native linking step
   (autolinking should pick up the `ios/`/`android/` native code automatically; the brotli native
   dependency still needs to be added by hand — see that README).

5. Edit `src/beaconConfig.ts` and fill in your real `apiUrl`, `apiKey`, `appId`, `channel`, and
   `publicKeyPem` (from your Beacon dashboard / `beacon keygen`).

6. Run it:

   ```bash
   npx react-native run-ios     # or run-android
   ```

## What this example demonstrates

- `BeaconUpdater.configure(...)` — called once from `index.js`, before `AppRegistry.registerComponent`
  (`src/beaconConfig.ts`).
- `BeaconUpdater.notifyAppReady()` — called once from `App.tsx`'s root-component mount effect (the
  crash-aware-rollback "healthy boot" ack).
- `BeaconUpdater.checkForUpdate()` — the "Check for update" button on `src/screens/HomeScreen.tsx`.
- `BeaconUpdater.downloadUpdate(update, onProgress)` — `src/screens/UpdateScreen.tsx`'s progress
  bar.
- `BeaconUpdater.applyUpdate(downloaded, { installMode: "immediate" })` — the "Apply update"
  button on the same screen.
- `<BeaconQaSwitcherModal>` — the "QA preview builds" button on `HomeScreen.tsx`, opening the
  in-app QA version-switcher (list invitations, preview a build, report pass/fail).

## Honesty note

**Update**: this example has now been run for real — scaffolded into a real bare RN 0.76 project,
linked against this monorepo's actual `@beacon/sdk-react-native`/`@beacon/shared` packages, and
installed on a real physical Android device (Samsung Galaxy A14, Android 15) over USB. `Check for
update`, the real download/verify/apply cycle, and `QA preview builds` were all exercised live
against a real running Beacon server — see the root README's "Verified live, the genuine
end-to-end product, on that real device" section and `packages/sdk-react-native/README.md`'s
"What's verified" section for the full narrative, including the real Windows/Gradle/Metro
environment issues found and fixed along the way. iOS is unchanged from before: no Mac was
available in this pass either, so it remains build-verified only (see the SDK README).
