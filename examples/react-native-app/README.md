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

## Honesty note

This example has not been run against a real scaffolded RN project or a real Beacon server in
this sandbox (no Xcode/Gradle/device available here) — it is written to the SDK's actual public
API (verified via `tsc --noEmit` at the monorepo root, see
`packages/sdk-react-native/README.md`), but treat the on-device behavior as unverified until you
run it yourself.
