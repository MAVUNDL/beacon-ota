# @beacon/sdk-react-native

React Native client SDK for [Beacon](../../SPEC.md) — a self-hosted OTA update platform. Talks to
the device-facing API in `packages/server/src/routes/deviceApi.ts`, applies binary-diff patches
produced by `packages/core/src/delta.ts`, verifies Ed25519 signatures produced by
`packages/core/src/signing.ts`, and implements crash-aware auto-rollback.

Published (eventually) as e.g. `react-native-beacon-updater`; inside this monorepo it's
`@beacon/sdk-react-native`.

---

## What's verified vs. what's specified-but-unbuilt (read this first)

Being direct about the boundary of what could actually be run in the environment this was built in:

**Verified — JS/TS layer** (Node + pnpm):
- The entire JS/TS public API (`src/*.ts`) type-checks cleanly: `pnpm --filter
  @beacon/sdk-react-native exec tsc --noEmit` exits 0, against real `react-native` 0.76 type
  definitions (installed as a devDependency purely for this check — see "Install" below for why
  that's a devDependency, not a runtime one).
- Every wire shape used (`CheckForUpdateRequest/Response`, `ReportStatusRequest`,
  `DeploymentEventType`, `InstallMode`) is imported from `@beacon/shared`, not redeclared, so it
  cannot drift from what `packages/server/src/routes/deviceApi.ts` actually accepts/returns.
- The Ed25519 verification logic (`src/ed25519.ts`) uses `@noble/curves`, a real, installed,
  pure-JS dependency — its API surface (`ed25519.verify(sig, msg, pub, opts)`) was confirmed
  against the installed package's own `.d.ts`, not assumed from memory.
- The pure-JS base64 codec (`src/base64.ts`) and the SPKI-PEM-to-raw-key parser
  (`src/ed25519.ts#parseEd25519PublicKeyFromPem`) are plain, dependency-free logic — testable
  with vitest the same way `packages/core` is, though no test file is included here (see
  "Known gaps" below).

**Verified — Android native module** (real toolchain, real build, updated after initial writing):
A bare RN 0.87.1 project was scaffolded, this package linked into it as a local dependency, and
put through a genuine `./gradlew :beacon_sdk-react-native:assembleDebug` — not just read-through.
This caught and fixed two real bugs the "specified but unbuilt" pass had missed:
  1. `react-native.config.js` silently failed to load (the package declared `"type": "module"`
     but the file used CommonJS `module.exports`), which would have broken autolinking for
     **both** platforms for any real consumer. Fixed by renaming it to `react-native.config.cjs`
     (Node's module-type detection respects the `.cjs` extension regardless of the package's
     `"type"` field, and RN's config loader's search path already included that extension).
  2. `local.properties`' `sdk.dir` needs forward slashes or escaped backslashes (Java
     `.properties` files treat `\` as an escape character) — a packaging/docs detail now called
     out in this README's install steps.
  With those fixed: autolinking correctly discovers the module (confirmed via `npx react-native
  config`), `org.brotli:dec` (now uncommented in `android/build.gradle`) resolves and links, and
  a clean `:clean :assembleDebug --rerun-tasks` produces real compiled `.class` bytecode and a
  real `beacon_sdk-react-native-debug.aar` — zero errors, zero warnings from this module's own
  code (two trivial deprecation warnings were found and fixed: an `@Suppress` on
  `createNativeModules`'s deprecated-override, and a redundant `package=` attribute in
  `AndroidManifest.xml`).

  **Update — this has now ALSO been run, live, on a real Android emulator** (Pixel 8 Pro, API
  level shipped with Android Studio's current image), not just built. A small runtime smoke-test
  app (`configure()`, `getCurrentVersion()`, `checkForUpdate()`, `notifyAppReady()`,
  `flushPendingCrashReport()` — one button each) exercised the actual JS↔Kotlin bridge end to end:
  - `configure()` — real success.
  - `getCurrentVersion()` → native `getConstants()` → real data back: `{"label":0,"appVersion":"1.0"}`.
  - `checkForUpdate()` → rejected with a **network-layer** error (no real Beacon server was
    running) — this is the *expected* outcome and still proves something real: `checkForUpdate()`
    resolves the device id via native `getOrCreateDeviceId()` before it ever touches the network,
    so reaching a network error (not a bridge error) confirms that native call succeeded.
  - `notifyAppReady()` → native `markBootSuccessful()` — real success.
  - `flushPendingCrashReport()` → native `getPendingCrashReport()` — real success (correctly
    reports nothing pending, since no crash-triggered auto-rollback has happened).

  Getting this actually running (as opposed to just compiling) surfaced real integration issues
  worth knowing about if you're linking this SDK into your own app the same way:
  - **A locally-linked (`file:`/workspace) copy of this package must not be a symlink into a
    Metro-bundled app's `node_modules`.** A plain `npm install file:../path/to/sdk-react-native`
    symlinks it by default, and if that path lives inside a larger monorepo, Metro's file-map
    crawler will follow the symlink and try to watch/crawl the *entire* monorepo (every sibling
    package's `node_modules` included) — in one case this hung Metro's bundler indefinitely.
    Copying the package in as a real directory (or publishing it as a normal npm dependency,
    which never has this problem) avoids it entirely. **Also watch out**: a later unrelated
    `npm install` in the same project can silently re-symlink an already-installed `file:`
    dependency as a side effect of resolving the rest of your dependency tree — if a previously
    working Metro setup mysteriously starts throwing `Cannot find module` again after installing
    something unrelated, check whether your local package got re-symlinked.
  - **`@beacon/shared`'s internal imports use explicit `.js` extensions** (e.g. `export * from
    "./types.js"` — correct, required Node16/NodeNext-style ESM syntax for the Node-side packages
    in this monorepo that also depend on it). Metro's default resolver doesn't apply the same
    `.js`→`.ts` mapping Node's own NodeNext resolution does, so a consuming RN app needs a small
    `metro.config.js` resolver tweak:
    ```js
    resolver: {
      resolveRequest: (context, moduleName, platform) => {
        if (moduleName.endsWith('.js')) {
          try { return context.resolveRequest(context, moduleName.slice(0, -3), platform); }
          catch (e) { /* fall through */ }
        }
        return context.resolveRequest(context, moduleName, platform);
      },
    },
    ```
  - **zod** (a real transitive dependency, via `@beacon/shared`) uses `export * as core from
    "..."` syntax that RN's default Babel preset doesn't transform on its own. Add
    `@babel/plugin-transform-export-namespace-from` (commonly already present as a transitive
    dependency) to your `babel.config.js`'s `plugins`.

  None of the three bullets above are bugs in this SDK's own code — they're integration realities
  of consuming a small monorepo-internal package (with Node-side ESM conventions) from Metro,
  documented here because they cost real debugging time to track down and the fixes are exactly
  as shown above.

**Update — a complete, real OTA update has now been delivered end-to-end.** The smoke test above
only got `checkForUpdate()` as far as a network-layer error, since no server was running at the
time. A full pass has since been run against an actually-live stack: real Postgres, a real Beacon
server, a real dashboard login, a real app + release created via the real `beacon` CLI, a real
Ed25519-signed bundle, downloaded and applied by this SDK's real Kotlin code, on a real
**release-mode** APK (not debug — see the `MainApplication.kt` section below for why that
distinction matters) running on a real emulator. Concretely, in one continuous session:
  1. A release build showing a blue "VERSION 1" banner, `currentBundleLabel: 0` (the bundle baked
     into the APK), called `checkForUpdate()` against the live server and got back a real signed
     release.
  2. `downloadUpdate()` pulled the real ~1 MB bundle; `applyUpdate()` verified its Ed25519
     signature and committed it. Force-stopping and relaunching the app showed
     `currentBundleLabel: 3` — proof the app was now booting from the OTA-applied file on disk,
     not the APK's read-only assets.
  3. A second release, differing from the first only by a banner color/text change, was deployed.
     The server correctly computed and served a **489-byte binary diff** (not the ~1 MB full
     bundle) once this specific device's `currentLabel` matched the diff's base release.
     `applyDiffPatch` decompressed it, replayed the COPY/INSERT stream against the currently-active
     bundle, and reconstructed the full new bundle byte-for-byte — verified by its Ed25519
     signature passing and, on relaunch, a genuine green "VERSION 2" banner with new text,
     `currentBundleLabel: 4`.
  This is the strongest evidence in this repository that the SDK, the server's signing/diffing/
  rollout logic, and the CLI/dashboard's release pipeline all interoperate correctly — not just
  individually, but as the actual product loop a real user would drive.

  This pass also caught real bugs *outside* this package that had never been exercised by any
  previous test (unit tests and the earlier smoke test both mocked or short-circuited before
  reaching them) — worth knowing if you're standing up your own Beacon server:
  - `packages/server`'s device-facing API (`/check-for-update`, `/report-status`) was
    **unreachable by any real device** until this pass — a routing/middleware bug meant the
    dashboard's session-auth middleware unconditionally rejected every device request first. See
    `packages/server/src/index.ts`'s git history for the fix and full explanation.
  - The local-fs storage provider's static file server never actually served a file back out
    correctly (a mount-prefix bug) — every bundle download would have 404'd. Also fixed; see
    `packages/server/src/index.ts`.
  - `GET /apps` was returning each app's encrypted signing-private-key blob to the dashboard
    client, unlike every other apps endpoint. Fixed to match.
  - The Android emulator gotcha of `localhost` resolving to the emulator itself rather than the
    host machine (only `10.0.2.2` does) applies to the storage download URL too, not just the API
    base URL — worth setting `BEACON_LOCAL_PUBLIC_BASE_URL=http://10.0.2.2:<port>/storage` rather
    than the `localhost` default when testing against an emulator.
  - A release build's `android:usesCleartextTraffic` defaults to `false` (RN's Gradle plugin sets
    this per build type) — local HTTP dev servers need a `network_security_config.xml` scoped to
    the dev host, not a blanket cleartext allowance.

**Update — `isMandatory` enforcement and `installMode: "immediate"`/`"on_next_resume"` are now
real, not just specified.** Earlier revisions of this SDK passed `isMandatory` through the wire
schema untouched but never did anything with it, and both native files left the reload/restart
step for `"immediate"`/`"on_next_resume"` as an explicit `TODO(project-specific)` (see "Known
gaps" below for why). Both gaps have since been closed on Android and verified live:
  - **The mechanism is a full process restart, not `ReactHost.reload()`.** `ReactHost.reload()`
    (RN's New Architecture equivalent of `ReactInstanceManager
    .recreateReactContextInBackground()`) was tried first and rejected after reading RN's own
    source (`DefaultReactHost.getDefaultReactHost`): it bakes a `JSBundleLoader` into the
    `ReactHost` once, at construction time, and caches that `ReactHost` in a process-lifetime
    singleton. On a device's first-ever OTA update, that loader was built pointing at the bundle
    baked into the APK's assets, because no OTA bundle file existed yet when the host app's
    `MainApplication` first evaluated its lazy `reactHost` property — so a bare `reload()` there
    would silently reload the *same old bundle*, not the one just committed, and never actually
    apply the update. A real process restart (relaunch the launcher `Activity`, then
    `Runtime.getRuntime().exit(0)` — the same technique `react-native-restart` uses) is correct on
    both the first-ever update and every later one, and works for classic-bridge host apps too
    (which have no `reactHost` at all). See `BeaconUpdaterModule.kt`'s `restartProcess()`/
    `restartProcessOnNextResume()` doc comment for the full reasoning.
  - **A real, previously-undiscovered bug was found and fixed while testing this live**, exactly
    the kind unit tests can't catch: the first working version of `restartProcess()` called
    `Runtime.getRuntime().exit(0)` immediately after `commitStagedBundle`'s
    `SharedPreferences.Editor.apply()` (async — queues the disk write and returns immediately).
    `apply()`'s write relies on Android's normal Activity-lifecycle hooks (`QueuedWork`) to get
    flushed to disk before the process actually dies; a raw `Runtime.getRuntime().exit(0)` bypasses
    those hooks entirely. The result, confirmed via `adb logcat`, was a genuine **infinite update
    loop**: `currentBundleLabel` silently reverted to its pre-update value on every restart, so the
    device never stopped reporting itself as out of date, re-downloaded and "re-applied" the exact
    same mandatory release, and restarted again — 22 process starts in just over a minute before it
    was caught and stopped. Fixed by switching that one write to the synchronous `.commit()` (this
    method already runs off the JS/UI threads, so the small blocking-disk-write cost is safe to
    pay) — re-tested from a clean install and confirmed it now settles after exactly **one**
    restart, `currentBundleLabel` persists correctly, and the second boot's auto-check correctly
    reports "up to date."
  - **Full live test, mandatory update, zero manual taps**: a fresh release-mode install (showing
    "VERSION 3", `currentBundleLabel: 0`) was launched with no interaction beyond tapping the
    launcher icon. On mount it auto-called `checkForUpdate()`, found a real release deployed via
    `beacon deploy --mandatory --rollout 100`, auto-downloaded it (the server sent the full ~1 MB
    bundle rather than a diff, correctly, since this device's `0`-label base didn't match the
    diff's base release), auto-applied it with `installMode: "immediate"` behind a non-dismissable
    "Mandatory update in progress" modal (no button, and `Modal`'s `onRequestClose` is a no-op so
    the Android back button can't escape it either), and the process restarted itself. The second
    boot came up on a genuine purple "VERSION 4" banner, `currentBundleLabel: 7`, and its own
    auto-check correctly reported "up to date" — no loop, no manual step anywhere in the sequence.
    This is driven by `apps/../App.tsx`-equivalent demo code, not by this SDK forcing a UI on your
    behalf — `isMandatory` enforcement is still a host-app policy decision (see `checkForUpdate()`'s
    returned `UpdateInfo.isMandatory` in "Public API" below); this SDK makes that policy *possible
    to enforce for real* rather than leaving `"immediate"` a no-op.

**Update — non-mandatory updates now use `installMode: "on_next_restart"` for real, and this pass
found two more genuine bugs** (one in this SDK, one in the demo's own build tooling — both only
found by actually running the thing, neither visible from reading the code):
  1. **SDK bug: a live infinite re-download loop, caused by `getConstants()` staleness.**
     `checkForUpdate()` used to build its request from `getCurrentVersion()`, which reads
     `getConstants()` — a value RN's bridge evaluates exactly once, at module init, and never
     re-queries (by design; that's the entire point of a "constants" export). `commitStagedBundle`
     mutates `currentBundleLabel` mid-session for `"on_next_restart"`/`"on_next_resume"` (the whole
     point of those modes is to *not* restart immediately), so the cached value goes stale the
     instant a non-mandatory update stages. Confirmed live: a fresh install auto-staged a real
     non-mandatory release correctly (no forced restart, banner unchanged — exactly right), but
     tapping "check for update" again *in that same session* reported the release that had JUST
     been staged as newly available all over again, and the SDK dutifully re-downloaded and
     re-"applied" it. Fixed by adding a real `@ReactMethod getCurrentBundleLabel()` that always
     re-reads the persisted value (Android confirmed live; iOS ported for parity, build-only —
     see `NativeBeaconUpdater.ts`'s spec doc on both methods for the full writeup) and pointing
     `checkForUpdate()` at it instead. Re-verified from a clean install: staging a release, then
     manually re-checking in the same session, now correctly reports "up to date"; a real
     force-stop/relaunch afterward boots the new bundle and itself reports "up to date" too.
  2. **Tooling bug: the demo app's own `assembleRelease` silently shipped a stale JS bundle.**
     While root-causing bug #1 above, the very first fix appeared to not work at all when tested
     live — same infinite loop, unchanged. Extracting `assets/index.android.bundle` straight out of
     the rebuilt APK and grepping it proved why: it didn't contain the string
     `"getCurrentBundleLabel"` anywhere — the fix was never actually in the code that ran. Gradle's
     `:app:createBundleReleaseJsAndAssets` task (the one that invokes Metro to produce the bundle
     baked into a release APK) was reporting `UP-TO-DATE` and skipping entirely across multiple
     `./gradlew assembleRelease` runs in a row, despite `App.tsx` and the SDK's own `.ts`/`.kt`
     sources having changed on disk — `--info` confirmed the task was genuinely being skipped, not
     merely logged confusingly. The reliable fix was `./gradlew assembleRelease --rerun-tasks`
     (confirmed: `114 actionable tasks: 114 executed`, vs. as few as 0 of the JS/Kotlin-relevant
     ones on the runs that silently kept the stale bundle) — a plain `clean` before `assembleRelease`
     should work too. **This is a real trap for anyone iterating on a release build in this repo's
     scaffold pattern**: a successful `BUILD SUCCESSFUL` with an unchanged-looking task list does
     NOT guarantee your latest JS/native edits are in the APK you just installed — when in doubt,
     `unzip -p app-release.apk assets/index.android.bundle | grep <a string you just added>` is the
     only way to be sure, and `--rerun-tasks` (or `clean`) is the fix if it's missing.

**Verified — iOS native module** (real toolchain, via GitHub Actions macOS CI — no local Mac was
available to build this on directly, so `.github/workflows/verify-ios-sdk.yml` does the same
scaffold-and-link dance as the Android check above, but on a `macos-15` runner): the workflow
scaffolds a throwaway bare RN app, links this package in, runs `pod install`, then a full
`xcodebuild ... -sdk iphonesimulator build`. It took four iterations to go green, each catching a
real, distinct bug:
  1. The runner's default Xcode (15.4) was older than RN 0.87 requires (≥ 16.1) — fixed by
     switching to `macos-15` and auto-selecting the newest available `Xcode_*.app`.
  2. `BeaconUpdater.swift` subclasses `RCTEventEmitter` and uses `RCTPromiseResolveBlock`/
     `RCTPromiseRejectBlock`, but only had `import Foundation` — never `import React`. This
     produced 48 cascading "cannot find type in scope" errors from one missing import.
  3. `constantsToExport`, `addListener`, and `removeListeners` all needed the `override` keyword
     — `RCTEventEmitter` already implements all three itself, contrary to this file's original
     (incorrect) comments claiming otherwise.
  4. `removeListeners`'s parameter type: the real `RCTEventEmitter` superclass takes a C `double`,
     not `NSNumber`. This is worth calling out specifically because an *earlier* pass at fixing
     `BeaconUpdater.m`'s `RCT_EXTERN_METHOD` declaration guessed `NSNumber` was correct (a
     plausible-sounding assumption that was never checked against the real header) — the eventual
     real compiler error ("conflicts with method 'removeListeners' from superclass... with the
     same Objective-C selector") is what proved that guess wrong and led to the actual fix
     (`double`, with `override func removeListeners(_ count: Double)` calling `super`). This is
     exactly the kind of mistake read-through review can introduce and only a real build catches.
  With those four fixes: `BUILD SUCCEEDED` — see the workflow's run history in the repo's Actions
  tab. **What this does NOT cover**: it builds the app, it does not run it — no simulator boot, no
  actual download/decompress/patch-apply exercised. The Brotli pod dependency is also still not
  wired up (see below) — the build succeeds because nothing in this CI check exercises
  `applyDiffPatch`'s code path, only that everything compiles and links.

**Update — a real physical Android device, not an emulator.** Every Android pass above used an
emulator; this one used a real phone (Samsung Galaxy A14, `SM-A145F`, Android 15) connected over
USB, and — unlike the earlier from-scratch smoke-test scaffolds — actually ran `examples/
react-native-app`'s own real files (`index.js`, `App.tsx`, `src/`), linked against this package
straight from the monorepo rather than a published copy. Getting there hit real, previously-
unencountered environment friction, all fixed at the root cause (full narrative in the root
README's "Verified live, the genuine end-to-end product, on that real device" section):
- A 100%-reproducible Gradle failure specific to this session's Windows/Git-Bash shell (`Could not
  move temporary workspace ... to immutable location`), fixed with `--no-watch-fs`.
- Metro couldn't resolve the linked workspace packages at all: `npm install <local path>` creates a
  Windows *Junction*, which needs `resolver.unstable_enableSymlinks`; pnpm doesn't hoist
  transitives the way Metro's hierarchical lookup expects, needing an `extraNodeModules` fallback
  to the consumer app's own `node_modules`; and (the exact same NodeNext `.js`-extension issue
  already documented above, independently rediscovered here) needing the same `resolveRequest`
  retry shown in that bullet.
- The local-fs storage provider's public base URL was still set to the Android *emulator's*
  special `10.0.2.2` host alias from earlier emulator-only testing — meaningless to a real device,
  which timed out reaching it. Fixed by switching to plain `localhost` paired with `adb reverse
  tcp:4000 tcp:4000`, which works for a real device or an emulator alike, unlike the emulator-only
  magic alias.

With all of that fixed: deployed a real Ed25519-signed release via the CLI, tapped "Check for
update" in the real running app, watched a real download progress bar and real on-device
"Verifying signature and applying…" (genuine `src/ed25519.ts` verification against the real public
key), and confirmed success two independent ways — the server's `deploymentEvents` recorded the
complete real lifecycle (`check` → `download_start` → `download_complete` → `apply_success`, zero
failures), and the device's own persisted native state (`getCurrentBundleLabel()`, read from disk,
independent of anything Metro serves) correctly advanced to the new release's label. The same
device also ran `<BeaconQaSwitcherModal>` for the first time anywhere outside a typechecker — see
this file's own "QA version-switcher modal" section below for that half of the story.

**Still NOT built or run**:
- **iOS** still leaves the reload/restart step for `installMode: "immediate"`/`"on_next_resume"` as
  an explicit `TODO(project-specific)` — Android's is now real (see "Update" above), but the same
  work (a process restart, or an iOS-appropriate equivalent) hasn't been ported to
  `BeaconUpdater.swift`/`.m`, and can't be exercised without a real Mac + simulator/device.
- The COPY/INSERT patch-replay loop in both native files mirrors
  `packages/core/src/delta.ts#applyBundlePatch` byte-for-byte and IS real, working logic (not a
  stub) — Android's has compiled and the module's other methods have been exercised live (see
  above), but round-tripping THIS specific method against `packages/core/src/delta.test.ts`'s
  actual fixtures on-device — i.e. actually applying a real diff patch — is still outstanding on
  both platforms, and requires a real Beacon server to serve one.
- **iOS specifically** has only been build-verified (macOS CI), never run live — that still needs
  a real Mac + simulator/device, which wasn't available for this pass either.
- iOS's Brotli pod dependency is still commented out in the podspec (see "Native Brotli
  dependency" below) — `applyDiffPatch` will throw at runtime on iOS until that's wired up.
- ~~`examples/react-native-app` has not been scaffolded into a real RN project or run on a
  device/simulator~~ — **update**: it now has, on a real physical Android device, in the pass
  described below (the earlier Android/iOS verification above used separate, throwaway
  smoke-test scaffolds instead, kept out of the repo — the iOS one is recreated fresh by CI on
  every run). iOS's own equivalent is still unrun, for the same "needs a real Mac" reason as
  everywhere else in this list.

## Install

```bash
npm install @beacon/sdk-react-native
# or: pnpm add / yarn add
```

Then, for the native side:

```bash
cd ios && pod install   # iOS — autolinking picks up ios/BeaconUpdater.podspec
```

Android autolinking (via `react-native.config.cjs`) should pick up
`android/src/main/java/com/beacon/*` automatically on a modern RN CLI project — no manual
`MainApplication.getPackages()` edit needed.

### Required: point your app at the OTA-applied bundle (Android)

Autolinking wires up the native *module*, but by itself an applied update is inert — the stock RN
template always boots `assets://index.android.bundle`, which lives inside the read-only APK and
can never be the file this SDK just downloaded and staged. Your `MainApplication.kt` has to check
for an applied bundle and tell `ReactHost` to load it instead. **This exact pattern has been
verified end-to-end** (real dashboard → real server → real signed release → real device, blue
"v1" banner replaced by a green "v2" banner after an OTA update, with `currentBundleLabel`
changing from `0` to the release's real label) — it is not a sketch:

```kotlin
// MainApplication.kt
import java.io.File
import com.beacon.BeaconUpdaterModule
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  private fun otaBundleFilePathOrNull(): String? {
    val bundle = File(applicationContext.filesDir, "BeaconUpdater/bundle-current.js")
    return if (bundle.exists()) bundle.absolutePath else null
  }

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList = PackageList(this).packages,
      jsBundleFilePath = otaBundleFilePathOrNull(), // <- the whole integration
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Must run before `reactHost` is ever touched — this is the boot-time crash-aware rollback
    // check (see "Crash-aware rollback contract" below). Revert-if-unhealthy has to happen here,
    // not in JS, because by the time JS can run, this launch has already committed to a bundle.
    BeaconUpdaterModule.performBootCheck(applicationContext)
    loadReactNative(this)
  }
}
```

If your app still uses the classic bridge (`ReactNativeHost`/`getJSBundleFile()` override) rather
than `DefaultReactHost`, the same idea applies: return `bundle-current.js`'s absolute path from
`getJSBundleFile()` when it exists, `null`/the default otherwise.

One important consequence: **this only works for release builds.** Debug builds load JS live from
Metro over the dev server and never consult `jsBundleFilePath`/`getJSBundleFile()` at all — there
is nothing to "OTA update" in debug mode, since Metro already serves whatever's on disk instantly.
Test this integration with `./gradlew assembleRelease`, not a debug build.

**You must add a native Brotli decoder dependency before this SDK will actually work** — see
"Native Brotli dependency" below. This is the one piece of native functionality this SDK cannot
provide standalone (no pure-JS or platform-builtin equivalent exists on either OS).

### Why is `react-native` a `devDependency` here, not just a `peerDependency`?

`peerDependencies` (the correct runtime contract: your app supplies `react`/`react-native`) is
what's declared for consumers. `react-native` is *additionally* a `devDependency` purely so this
package's own `tsc --noEmit` check has real type definitions to resolve `TurboModuleRegistry`,
`NativeEventEmitter`, etc. against, inside this monorepo's CI — same pattern most published RN
library packages use (e.g. via `react-native-builder-bob` templates).

## Native Brotli dependency (required — read before shipping)

Beacon Delta Format v1 patches (`packages/core/src/delta.ts`) are brotli-compressed. Neither iOS
nor Android ships a built-in Brotli decoder:

- **iOS**: Apple's `Compression` framework supports LZFSE/LZ4/LZMA/zlib — **not** Brotli. Add a
  Brotli pod, e.g. in `BeaconUpdater.podspec` (currently commented out):
  ```ruby
  s.dependency "brotli", "~> 1.1"
  ```
  then replace `BrotliNotLinkedDecoder` in `ios/BeaconUpdater.swift` with a real wrapper around
  that pod's `BrotliDecoderDecompress` C API (a single-shot call — patches are already read fully
  into memory before decompression, so no streaming API is needed).

- **Android**: already enabled — `android/build.gradle` ships with
  ```gradle
  implementation "org.brotli:dec:0.1.2"
  ```
  uncommented by default. `BeaconUpdaterModule.kt` imports and calls
  `org.brotli.dec.BrotliInputStream` directly — this is Google's own pure-Java reference decoder
  (no NDK/native-toolchain step required). This resolution was confirmed with a real Gradle build
  (see "What's verified" above) — nothing further to do on Android for this dependency.

Until iOS's pod is wired up, `applyDiffPatch` will throw at runtime there (a clear
`BEACON_PATCH_APPLY_FAILED` rejection). Apps that only ever use full-bundle updates (`isDiff:
false` — see `deviceApi.ts`'s fallback behavior when a device isn't on the diff's exact base
release) never hit this path, but should still wire up the iOS pod before enabling diff patches
server-side for iOS users.

### Android Gradle setup note: `local.properties`

If your app's `android/local.properties` writes `sdk.dir` with Windows-style backslashes (e.g.
`sdk.dir=C:\Users\you\AppData\Local\Android\Sdk`), the Android Gradle Plugin will fail with a
cryptic `IOException: The filename, directory name, or volume label syntax is incorrect` — Java
`.properties` files treat `\` as an escape character. Use forward slashes instead
(`sdk.dir=C:/Users/you/AppData/Local/Android/Sdk`), which works identically on Windows. This
isn't specific to this SDK, but it's exactly what a clean verification build of this module hit
first, so it's documented here rather than assumed obvious.

## `configure()`

Call once at app boot, before rendering (e.g. top of `index.js`):

```ts
import { BeaconUpdater } from "@beacon/sdk-react-native";

BeaconUpdater.configure({
  apiUrl: "https://ota.example.com/api/v1",
  apiKey: "<device API key, from Beacon dashboard Settings -> API Keys>",
  appId: "<apps.id, uuid>",
  channel: "production",
  publicKeyPem: `-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----`,
});
```

See `BeaconUpdaterConfig` (`src/types.ts`) for every option, including `getDeviceId`,
`bootAckDelayMs`, and `onLogEvent`.

## Public API

```ts
BeaconUpdater.configure(config: BeaconUpdaterConfig): void
BeaconUpdater.getCurrentVersion(): { label: number; appVersion: string }
BeaconUpdater.checkForUpdate(): Promise<UpdateInfo | null>
BeaconUpdater.downloadUpdate(update: UpdateInfo, onProgress?: (p: DownloadProgress) => void): Promise<DownloadedUpdate>
BeaconUpdater.applyUpdate(downloaded: DownloadedUpdate, options: { installMode: InstallMode }): Promise<void>
BeaconUpdater.notifyAppReady(): Promise<void>
BeaconUpdater.flushPendingCrashReport(): Promise<void> // usually not called manually — see below
```

`UpdateInfo`, `DownloadedUpdate`, `DownloadProgress`, `InstallMode`, `CheckForUpdateRequest`/
`Response`, `ReportStatusRequest`, `DeploymentEventType` are all exported from the package root —
import types from `@beacon/sdk-react-native`, not `@beacon/shared`, unless you specifically need
something this package doesn't re-export.

### `checkForUpdate()`

POSTs `${apiUrl}/check-for-update` with the exact shape `CheckForUpdateRequestSchema`
(`@beacon/shared`) validates, using `getCurrentVersion().appVersion` for `currentVersion` and the
resolved device id (see "Device id strategy"). Resolves `null` when `updateAvailable: false`; only
rejects on an actual request failure.

`currentLabel` deliberately does **not** come from `getCurrentVersion()` — it comes from a
dedicated always-fresh `getCurrentBundleLabel()` native call. Found live: with the cached
`getConstants()` value, calling this a second time in the same session after staging a
non-mandatory (`"on_next_restart"`/`"on_next_resume"`) update would report the just-staged release
as newly available all over again, and the SDK would re-download and re-apply it in a loop. See
"What's verified" above for the full story.

### `downloadUpdate(update, onProgress?)`

Streams `update.downloadUrl` to a native temp file (never buffers the whole response through the
JS bridge). Reports `download_start` before the transfer and `download_complete`/
`download_failed` after, per the `DeploymentEventType` contract. `onProgress` fires with
`{ bytesWritten, contentLength, fraction }` as native progress events arrive.

### `applyUpdate(downloaded, { installMode })`

1. Native reconstructs the full bundle — if `update.isDiff`, by applying the Beacon Delta Format
   v1 patch against the currently-active bundle (`applyDiffPatch`); otherwise the downloaded file
   already *is* the full bundle (`applyFullBundle`). Either way the result is **staged**, not yet
   active.
2. JS reads the staged bytes back (`readStagedBundle`) and verifies the Ed25519 signature over
   them (`src/ed25519.ts`, via `@noble/curves`) against `publicKeyPem`. This matters because the
   server signs the **full bundle**, never the diff (`packages/server/src/routes/releases.ts`:
   `signBundle(privateKeyPem, newBundle)`) — verification only makes sense post-reconstruction.
3. On success: `commitStagedBundle` swaps the staged file in, arms the boot-health flag (see
   "Crash-aware rollback contract"), and handles `installMode`. Reports `apply_success`.
4. On failure (patch-apply error OR signature mismatch): the staged file is discarded, the
   previously-active bundle is **never touched**, `apply_fail` is reported, and the returned
   promise rejects — this SDK never silently ignores a failed apply.

### `getCurrentVersion()`

Synchronous; reads `NativeBeaconUpdater.getConstants()`. `label: 0` means "still on the bundle
shipped inside the app binary — no OTA update has ever been applied".

**Caveat, found live, not just reasoned about:** `getConstants()` is evaluated once by RN's bridge,
at module init, and never re-queried — correct for `appVersion` (genuinely fixed for the process's
lifetime) but not for `label`, which changes mid-session for `"on_next_restart"`/`"on_next_resume"`
applies. Use this for a cheap "what's currently running" display; do not use it to decide "did my
update apply yet" within the same session — it will keep saying the pre-update label until the app
actually restarts. `checkForUpdate()` uses a separate, always-fresh native call internally for
exactly this reason (see above).

### `restartApp()`

Standalone, callable-anytime restart — the same mechanism `applyUpdate({ installMode:
"immediate" })` triggers automatically, exposed on its own so a host app can decouple "when did I
stage this update" from "when should it actually take effect". For an update staged earlier with
`"on_next_restart"`/`"on_next_resume"`, the bundle file was already swapped in at commit time;
this just makes it live — no re-download, no re-verification. Verified live on Android (a real
process restart); iOS declares the same method but its reload is the same open
`TODO(project-specific)` as `applyUpdate`'s `"immediate"` case (see "What's verified").

## `<BeaconUpdaterProvider>` / `useBeaconUpdate()`

A reactive convenience layer on top of everything above, added specifically to close a gap a
competitor's product tour made obvious: every consumer of the imperative API was going to
hand-roll the exact same thing — check on mount, check again on every foreground, hold it in
`useState`, decide an `installMode`, track progress. That's exactly what this SDK's own
end-to-end demo app did by hand (see the root README's "Verified end-to-end" section) before this
existed. `src/BeaconUpdaterProvider.tsx` generalizes that into the SDK itself:

```tsx
import { BeaconUpdaterProvider, useBeaconUpdate } from '@beacon/sdk-react-native';

function App() {
  return (
    <BeaconUpdaterProvider>
      <UpdateBanner />
      <RestOfApp />
    </BeaconUpdaterProvider>
  );
}

function UpdateBanner() {
  const { status, pending, isRestartRequired, progress, restartNow } = useBeaconUpdate();
  if (isRestartRequired) {
    return (
      <Banner onPress={restartNow}>
        Update ready{pending?.releaseNotes ? `: ${pending.releaseNotes}` : ''} — tap to restart
      </Banner>
    );
  }
  if (status === 'downloading' && progress) return <Banner>Downloading… {Math.round(progress.fraction * 100)}%</Banner>;
  return null;
}
```

By default the Provider: calls `notifyAppReady()` once on mount; calls `checkForUpdate()` on
mount and on every background→active `AppState` transition (disable with
`checkOnForeground={false}`); and as soon as an update is found, automatically downloads and
applies it (disable with `autoDownload={false}` to only populate `pending` and drive everything
via manual `applyNow()`/`checkNow()` calls instead). `installMode` per update defaults to
`isMandatory ? "immediate" : "on_next_restart"` — override with `resolveInstallMode`.

`useBeaconUpdate()` returns `{ status, current, pending, progress, isRestartRequired, error,
checkNow, applyNow, restartNow }` — see `BeaconUpdaterProvider.tsx`'s doc comments for the full
field-by-field contract. `pending.releaseNotes`/`pending.author` (see "Release notes and author"
below) are exactly what this is *for*: building the "what's new" banner above without a second
network round-trip.

**Honesty note**: typechecked against this package's real `react`/`react-native` devDependencies
and built on top of methods (`checkForUpdate`, `downloadUpdate`, `applyUpdate`, `restartApp`) that
are independently live-verified — but the orchestration in this file itself (the `AppState`
wiring, the state machine) has not yet been exercised inside a real linked app the way the rest of
this SDK's Android path has. Treat it the same as any other "specified, reasoned about, not yet
run live" code in this repo until it has been.

## Release notes and author

`checkForUpdate()`'s resolved `UpdateInfo` now includes `releaseNotes` (mirrors the release's
`description` — set via `--description` on `beacon deploy`, or the dashboard's release dialog) and
`author` (the display name of whoever created the release, or `null` for releases predating this
field, ones created by a since-deleted user, or ones pushed by a bare API key with no dashboard
session attached). Both are `null`-safe by design — a host app's "what's new" UI should treat
either as optional. Verified live end-to-end: `beacon deploy --description "..."` as a real
dashboard-session user, then a real `POST /check-for-update` call, both round-tripped correctly
(see `packages/server/src/routes/deviceApi.ts` and `releases.ts`'s `withAuthorName` for exactly
what's joined and — just as importantly — what's deliberately NOT joined, to avoid leaking
anything beyond a display name).

## Promoting a release across channels

`beacon releases promote --release <label> --channel <source> --to <target> [--rollout <n>]`
(dashboard-API-backed: `POST /releases/:releaseId/promote`) copies an already-uploaded,
already-signed release into a different channel of the same app — e.g. "this exact build passed
staging, ship the identical bytes to production" — without re-uploading the bundle file. Verified
live: promoted a real release from `production` to `staging` and confirmed the new release's
`bundleHash` and Ed25519 `signature` are byte-for-byte identical to the source's (Ed25519
signatures are deterministic over the same message, so the original signature still verifies
correctly on-device regardless of which channel it travels through) — only the binary diff is
genuinely recomputed, since a diff is always relative to the *target* channel's own previous
release, which is very likely a different lineage of bytes entirely.

Dashboard UI: a "Promote to channel…" button on the release detail page
(`apps/dashboard/components/promote-release-dialog.tsx`) — named that way, not just "Promote", to
stay distinct from the same page's pre-existing "Promote to 100%" button, which does something
unrelated (bump this same release's rollout within its current channel). Opens a dialog with a
target-channel picker and a rollout slider; on success, navigates straight to the new release's own
detail page. Verified live in a real browser: promoted release #11 from `production` to `staging`
at 10% and landed on the new release (`#2` in staging) showing "promoted from another channel",
the correct rollout, and a genuinely small recomputed diff (28 bytes) against staging's own history.

## Self-healing rollback

**The gap this closes**: in most OTA platforms (Beacon's own `PATCH`-based rollback included, until
now), "rollback" only changes what the server *offers* to devices that haven't checked in yet.
`check-for-update` only ever offers a release with `label > currentLabel` — a device that already
applied the bad release has a `currentLabel` that's already higher than anything genuinely older,
so there is nothing left to "roll back to" without a *new*, higher-labelled release to hand it.
Concretely: an operator clicks "Rollback", feels reassured, and every device that already updated
stays on the broken build indefinitely — until someone remembers to push a real fix.

`POST /releases/:releaseId/rollback` now closes that gap itself. After marking the release
`rolled_back`, it looks for the most recent still-`active` release in the *same* channel with a
lower label — the last version known to be good — and, if its bundle is still in storage, re-ships
its exact bytes as a brand-new release at 100% rollout (see `packages/server/src/lib/
releaseRecovery.ts`'s `autoHealRollback`, sharing its bundle-copying core with `promote` — see
below). Devices already stuck on the bad build see this as a completely ordinary update on their
very next check and self-heal, with zero manual redeploy. The response's `recoveryRelease` field
is `null` only when there's genuinely nothing to recover to (the channel's first-ever release was
the one rolled back) or the last-good bundle is no longer in storage — the rollback itself always
still succeeds either way. Wired into **both** rollback paths: an operator's manual click (dashboard
or `beacon rollback`) and the server's own crash-rate-triggered automatic rollback
(`deviceApi.ts`'s `crash_detected` handler) — a bad release doesn't care which mechanism caught it,
so both self-heal identically. A `.returning()`-checked optimistic-concurrency guard on the
crash-triggered path prevents two near-simultaneous crash reports from both creating a duplicate
recovery release.

**Verified live, on a real Android emulator, not just typechecked** — a genuine broken-mandatory-
release-then-recovery loop, no shortcuts:
1. Deployed a real **mandatory** release with a bright red "BROKEN" banner. The device auto-checked
   on launch (no taps — see `useBeaconUpdate()` above), auto-downloaded, and auto-applied it with a
   real forced process restart — the red banner appeared with zero user interaction, exactly the
   `isMandatory` enforcement verified earlier in this README.
2. Clicked "Rollback" in the real dashboard UI on the real running dev server. The response's
   `recoveryRelease` came back non-null: a brand-new release re-shipping the last good build's exact
   bytes, at 100% rollout.
3. Relaunched the still-broken device (simulating its own next natural check-in, no special
   handling): it auto-detected the recovery release as a completely ordinary update — in one pass
   even as a genuine 130-byte binary diff, since the recovery release's bytes were close to what the
   broken build already had on disk — downloaded, staged, and after one more relaunch **booted back
   onto the last known-good banner**, all without a single manual redeploy.

This same emulator pass also caught one real, live operational bug worth documenting rather than
quietly working around: the server process serving requests at the time had been restarted at some
point via a bare `tsx watch src/index.ts` instead of the `dev` script's `--env-file-if-exists=.env`
— silently dropping `BEACON_LOCAL_PUBLIC_BASE_URL` back to a `localhost` default no emulator can
reach, so real devices got a real `ConnectException` trying to download an otherwise-correct
release. The fix (restart it via the actual `dev` script) was immediate, but to stop this from
costing debugging time again, the server now logs its effective `BEACON_LOCAL_PUBLIC_BASE_URL` at
startup (`packages/server/src/index.ts`) — a wrong value is now visible in the boot log itself,
not just as a downstream device-side download failure minutes or hours later.

## Staging, then production — what the two built-in channels actually do

Every app is seeded with two channels, `production` and `staging` (`packages/server/src/routes/
apps.ts`'s app-creation handler) — verified live to be genuinely isolated from each other, not just
named differently: a release deployed to `staging` is invisible to a device configured for
`channel: "production"` (`checkForUpdate()` only ever queries the one channel named in
`BeaconUpdaterConfig.channel`) until it's explicitly promoted. Concretely demonstrated in the same
emulator pass as the rollback recovery above:
1. `beacon deploy --channel staging` shipped a release. The production-configured device's very
   next auto-check found nothing new — proof the two channels don't leak into each other, not an
   assumption from reading the code.
2. `beacon releases promote --channel staging --to production` copied that *exact same signed
   release* into `production` with zero re-upload (see "Promoting a release across channels" below).
   The production device's next auto-check now found it immediately, as a genuine binary diff
   against what it already had.

This is the same "test in staging, ship the identical bytes to production" workflow Stallion's own
product tour calls out as a headline feature (see `docs/feature-comparison.md`'s note on
"buckets") — Beacon's version needs no separate upload step at promotion time, since `promote`
already reuses the exact bytes rather than asking for a second upload.

## Automated test coverage for the server's release/rollback/promote logic

`packages/server/src/routes/releases.test.ts` (new) — real integration tests, not mocks: drives
the actual Hono `app` in-process via `app.request()` against the same local dev Postgres + local-fs
storage the rest of the repo uses. Before this, `releases.ts` (create/promote/rollback) and
`releaseRecovery.ts` (self-healing rollback) had **zero** automated coverage — everything above was
verified only by hand, live, on a real emulator. That live pass proved things a test genuinely
can't (a real signed bundle downloaded and applied by real native code on a real device) but isn't
repeatable, isn't fast, and can't run in CI; this file is the safety net for the HTTP/DB layer's own
correctness underneath that. 13 tests cover: diff-vs-no-diff release creation, promote across
channels with byte-identical `bundleHash`/`signature`, promote-into-same-channel correctly
rejected, both self-healing rollback cases (including confirming a device stuck on the bad release
genuinely gets offered the recovery release via a real `check-for-update` call, and confirming
`recoveryRelease: null` when there's nothing to recover to), and the canary allowlist below. Creates
one fresh, uniquely-named org per run and deletes it (cascading through users/apps/channels/
releases) in `afterAll` — verified live that a run leaves zero trace in the database afterward.

Two small enabling changes made this possible: `packages/server/src/index.ts` now guards its real
`serve()` call to only run when the file is executed directly (compares `import.meta.url` against
`process.argv[1]`, not a `NODE_ENV` convention) so importing `app` for testing doesn't also try to
bind a port and collide with a real running dev server; `packages/db/src/client.ts` exports a new
`closeDb()` to close the shared connection pool, without which `vitest run` hangs after tests finish
instead of exiting (an open `postgres` socket is a real Node event-loop handle).

## Human-readable bundle diff — "what exactly did we change"

Every release already stored two things about how it differs from the last one: `bundleUrl` (the
full bytes) and `diffUrl` (`@beacon/core`'s `createBundleDiff` — a compressed COPY/INSERT *binary*
patch a device downloads and applies). Neither answers "what code actually changed" for a human
looking at the dashboard — `diffUrl` answers "how many bytes does a device need", and decoding it
by hand means implementing brotli + the Beacon Delta Format v1 op stream just to read a diff.
Nothing before this let anyone actually see the change.

`GET /releases/:releaseId/diff` (CLI: `beacon releases diff`; dashboard: a new "Changes" tab on
the release detail page) fetches both this release's bundle and the one it's compared against
(the release its own binary patch already targets, falling back to the immediately preceding
release in the channel) and computes a real, **GitHub-style** text diff —
`packages/server/src/lib/bundleDiff.ts`.

**First cut of this feature word-diffed the raw minified text and it was unusable** — technically
precise, but a real `--dev false` Metro bundle is minified onto one or a handful of unindented
lines with single-letter identifiers, so word-diffing it rendered as a wall of gibberish with no
line structure for a human to anchor on (this was live user feedback after shipping it, not a
theoretical concern). The fix: both bundles are run through `js-beautify` before diffing — purely
cosmetic re-formatting for display, it never touches what's actually stored or shipped to devices
— which restores real indentation and line breaks, and the diff itself switched to a genuine
line-based diff via the `diff` package's `structuredPatch` (the same algorithm behind `git
diff`/GitHub's unified diff view: real hunks with line numbers and a few lines of surrounding
context, not the whole file, collapsing everything else with a `⋯` separator between hunks).
Within each changed line, `diffWordsWithSpace` still highlights the exact words that changed —
GitHub's own diff view combines line-level hunks with word-level highlighting the same way, so this
isn't a novel format, it's matching the one every developer already reads diffs in every day.
Reaching for two small trusted dependencies (`js-beautify`, `diff`) instead of writing a formatter
and a diff algorithm from scratch was the right tradeoff here, same reasoning as before — this is a
diagnostic/inspection tool, not the product's core differentiator the way the binary patch codec is.

**Verified live end to end on real, independently-minified ~1 MB Metro bundles** (not synthetic
fixtures — the actual release-mode output from this session's demo app), via both the CLI and the
dashboard's "Changes" tab, after the beautify+line-diff rework: comparing two real releases whose
only source difference was a banner color and a banner string now renders as a proper diff — real
line numbers either side, `@@ -37091,7 +37091,7 @@`-style hunk headers, full-row red/green
backgrounds, and *exactly* `"#0d9488"` → `"#ea580c"` and `"VERSION 15 (GOOD)"` → `"VERSION RAMP
TEST"` highlighted as the changed words within their lines — indistinguishable in shape from a
`git diff` of readable source. The honest caveat, visible in that same real output: beautification
restores structure, not original identifier names — independently-minified builds still show some
inevitable variable-rename noise (e.g. two short identifiers swapping which minified name they
got) as real, correctly-detected line changes alongside the actual edit. This answers "what
changed in the shipped code, laid out the way a diff should be", not "what would the diff look
like before minification" — no build artifact here retains the original per-file source, since
only the final bundle is ever uploaded.

Integration-tested too: a release with a known small change against a large shared padding prefix
produces a real line-based hunk with correct old/new line numbers, and the changed line's word
segments correctly isolate only the changed word as `changed: true` while an *adjacent,
deliberately similar* token (`-world` in `hello-world` vs `goodbye-world`) stays `changed: false`
on that same line — proving both line-level structure and word-level precision, not just "some
diff came back". Also covers the "first release in a channel" case (nothing to compare against,
reported as `available: false` with a reason), the no-visible-difference-once-reformatted case
(hunks: []), and the this-release-is-too-large-to-diff-in-a-browser-tab cap (2 MB per side,
generous for this project's demo bundles, tunable if a real bundle needs more headroom).

### "Files changed" — the same diff, per file

The obvious next question after seeing one giant diff is GitHub's own next tab: which *files*
changed? A release bundle doesn't literally have files anymore — Metro packs every source module
into one JS file — but it does still have real module boundaries: Metro's require runtime wraps
every module, dev and release builds alike, as `__d(function(g,r,i,a,m,e,d){ ...body... }, <id>,
[<dep ids>])`. In a dev bundle that call also carries the original file path as a 4th argument (for
the error overlay/HMR); checked against this project's own real release bundles rather than
assumed — **zero of 542 modules in a real `--dev false` bundle carried that argument**. Metro's
release serializer strips it to save bytes. So there is no original file name left to recover here
without also generating, uploading, and storing a source map — a materially bigger feature nothing
in this codebase does today — but the module boundary itself is real, and stable across two builds
of the same source tree as long as nothing upstream in the dependency graph shifted its numbering.

`splitBundleIntoModules` (`packages/server/src/lib/bundleDiff.ts`) finds every module's start/end by
matching that literal `__d(function(` / `},<id>,[<deps>])` shape — deliberately not a full JS
parser (matching braces correctly inside every string/template/regex literal is a parser's job, and
this is a diagnostic view, not the product's core differentiator) — and sanity-checks its own
output rather than ever guessing: if a module's boundaries don't line up cleanly, the whole split is
discarded (`files: null`) and the existing whole-bundle diff is served on its own, unaffected.
When it succeeds, each module present in only one build, or whose raw bytes differ between builds,
becomes one "file" — labelled `Module #<id>`, not a path, since that's honestly what's known — with
its own beautified, line-based, word-highlighted diff (same renderer as the whole-bundle view,
just fed a smaller slice); modules whose bytes are byte-identical are omitted entirely, the same
way GitHub only lists files that changed. CLI: `beacon releases files`. Dashboard: a new "Files"
tab alongside "Changes".

**Verified live on the same real, independently-minified ~1 MB Metro bundles** used above (542
real modules each): asking for the "Files changed" view on the release whose only source
difference was a banner color and string returned **exactly one file** — `Module #516`, status
`modified`, `+25 -25` lines — matching the whole-bundle diff's stat line exactly, confirmed via
both `beacon releases files` (colorized terminal output, gutter + hunk headers scoped to that one
module) and the dashboard's collapsible "Files" list in a real browser.

**Honest limitation, stated up front rather than hidden**: Metro's module ids are assigned during
that one build's dependency-graph traversal — they are not a stable hash of the file path, so
adding or removing an unrelated dependency upstream can shift every downstream module's id and
make this view report far more "changed" files than a person actually touched. `computeBundleDiff`
detects this (more than 30% of modules differing between the two builds) and surfaces a
`filesNote` explaining it rather than silently presenting renumbering noise as real changes — shown
in both the CLI and the dashboard when it fires. For the common OTA case — a small in-place
tweak, no new dependencies — module ids stay put and the file list is exactly the files that
changed, as demonstrated above.

### Real source diff — the actual React Native code, not the bundle

Direct user feedback on "Files changed": useful, but `Module #516` isn't what anyone actually
wants to look at — the ask was to see the *real* code, `App.tsx`, `components/*.tsx`, the way
GitHub shows a pull request's changed files. Nothing about the bundle can answer that; Metro never
retains original file paths in a release build (see `splitBundleIntoModules`'s doc comment above),
so there is no amount of cleverness applied to the bundle itself that recovers them.

The only place real source still exists is the machine that ran `beacon deploy` — so that's where
this computes the diff. `beacon deploy` best-effort runs `git rev-parse HEAD` in the directory it's
invoked from, fetches the channel's previous release's recorded commit, and — if that commit is
still available locally — runs a real `git diff <previous>..<current>` and uploads the resulting
unified diff text alongside the bundle (`packages/cli/src/commands/deploy.ts`). Nothing server-side
ever computes, guesses, or reconstructs this; the server only ever stores and re-serves exactly
the text the CLI already produced.

**Deliberately not a live call to a hosted git provider's API.** The obvious alternative —
call GitHub's/GitLab's compare API for a real diff — was considered and rejected: it would mean a
self-hosted Beacon server storing a personal access token to your git host and reaching out to it
on every page load, a real regression against this project's own "self-hosted, nothing calls home"
positioning (see the root README's feature table). A local `git diff`, computed once at deploy
time by the same machine that already has the real source checked out, needs no token, no
outbound call, and works identically whether the repo lives on GitHub, GitLab, a self-hosted
Gitea, or nowhere at all.

`packages/server/src/lib/sourceDiff.ts`'s `parseGitUnifiedDiff` turns that stored text back into
the same hunk/line/segment shape `bundleDiff.ts` already renders — real file paths (`old`/`new`,
handling added/removed/renamed/modified), real hunk headers, real line numbers, word-level
highlighting within changed lines — so the dashboard's new "Source" tab and `beacon releases
source` share the exact same rendering component as "Changes"/"Files". No beautify step here,
unlike the bundle diffs: this is already real, human-authored, properly indented source, so
running a JS-only formatter over genuine TSX would be pointless at best.

**Verified live, end to end, on a real two-commit git repository** created for this pass:
initial commit with `App.tsx`/`styles.ts`; second commit adding a brand-new `components/Header.tsx`
and changing the same banner color/text used throughout this session's other diff proofs
(`#0d9488` → `#ea580c`, `"VERSION 15 (GOOD)"` → `"VERSION RAMP TEST"`). `beacon deploy` from that
checkout captured the commit and the diff automatically, no flags needed; `beacon releases source`
and the dashboard's "Source" tab both rendered the real file list — `App.tsx` **Modified** `+2 -2`,
`components/Header.tsx` **Added** `+10 -0` — with real TSX source, real indentation, real import
statements, and the exact same two edits highlighted at the word level. This is a genuinely
different artifact from every other diff view in this project: the *only* one that shows what a
person actually typed.

**Full-file context, not a windowed snippet.** Real follow-up feedback on the first cut of this
feature: seeing only a `git diff`-default few lines around each change (the same convention
`bundleDiff.ts`'s whole-bundle/module diffs use) wasn't enough to tell whether the rest of the file
still made sense — there was no way to scroll through the complete file. Fixed by having
`beacon deploy` run `git diff --unified=<a very large number>` (`FULL_FILE_CONTEXT_LINES` in
`deploy.ts`) instead of git's small default context, which folds each changed file's *entire*
content into one hunk — the real edit highlighted in place, everything else genuinely unchanged
context, scrollable top to bottom like a normal file view. Re-verified live on the same repository
with a third commit: `App.tsx`'s diff now reports `@@ -1,15 +1,15 @@` — line 1 through the file's
actual last line — and the dashboard box scrolls through all 16 rendered lines (15 source + the
line-count caption) with the one changed line highlighted in the middle, exactly where it is in
the real file.

**Honest limitation, stated up front**: this only exists when `beacon deploy` runs inside a real
git checkout *and* the previous release's commit is still reachable locally — a shallow CI clone
(`actions/checkout` defaults to depth 1) commonly won't have it. `computeSourceDiff` reports this
plainly (`available: false` with a specific reason) rather than showing nothing unexplained; fixing
it in CI is a one-line `fetch-depth: 0` (or a large-enough depth) in the checkout step. Full-file
context also means the existing 512 KB attach cap was tight for anything beyond a couple of small
files, so it's now 1 MB (`MAX_SOURCE_PATCH_BYTES`, kept in lockstep between the CLI and the server)
— still bounded, just sized for whole files rather than fragments.

## Configurable crash-rate threshold, webhook notifications, and scheduled rollout ramp

Three more gaps closed in the same pass, all server-side (`packages/db/src/schema.ts` gained
`apps.autoRollback{MinSampleSize,CrashRateThreshold,ObservationWindowMs}`, `apps.webhookUrl`, and
`releases.ramp{FromPercentage,ToPercentage,DurationMs,StartedAt}` — one migration,
`0002_greedy_odin.sql`):

- **Per-app crash-rate threshold.** `AUTO_ROLLBACK_DEFAULTS` (`packages/shared/src/types.ts`) was
  a single hardcoded global — `shouldAutoRollback` already accepted per-call overrides, but the
  only production call site (`deviceApi.ts`'s `crash_detected` handler) never passed any. `PATCH
  /apps/:appId/auto-rollback-config` (CLI: `beacon apps auto-rollback get/set`) now lets each app
  set its own `minSampleSize`/`crashRateThreshold`/`observationWindowMs`, actually wired into that
  same call site. Verified by an integration test that a fresh app-level override
  (`minSampleSize: 2, crashRateThreshold: 0.5`) genuinely changes when auto-rollback fires — 2
  `crash_detected` reports against a release that would never trip the global default's
  `minSampleSize: 10` correctly triggered rollback under the override.
- **Webhook notifications.** Nothing in this codebase previously notified anyone of anything —
  no webhook, no email, no Slack message existed for any event. `packages/server/src/lib/
  webhooks.ts`'s `notifyRollback` now fires a best-effort JSON POST to `apps.webhookUrl` (set via
  the same `auto-rollback-config` endpoint) on both `rollback_manual` and `rollback_auto` —
  deliberately swallows its own errors and time-boxes itself to 5s so a misconfigured or
  unreachable endpoint can never affect whether the rollback (or its self-healing) actually
  completes. Verified with a real local HTTP server in the integration test suite: asserted the
  exact JSON payload received for both a manual dashboard-triggered rollback and a real
  crash-triggered automatic one.
- **Scheduled rollout ramp.** No comparable OTA tool in this project's research (Stallion's
  walkthrough included) auto-ramps a rollout percentage over time — every one treats it as a
  single number an operator edits by hand. `@beacon/core`'s `rolloutRamp.ts` (`computeRampedPercentage`,
  `isRampComplete`) is the pure linear-interpolation math (supports ramping down as well as up);
  `packages/server/src/lib/rolloutRampScheduler.ts` is a real background `setInterval` (started
  from `index.ts`, guarded by the same `isMainModule` check that guards `serve()`, so importing
  `app` for tests never also starts a real interval) that recomputes and persists every active
  ramp's `rolloutPercentage` every 30s, clearing the ramp fields once complete.
  `POST/DELETE /releases/:releaseId/ramp` (CLI: `beacon releases ramp start/cancel`). **Verified
  live against the real running server, real wall-clock time, not an injected test clock**:
  deployed a fresh release at 10%, started a 1-minute ramp to 100%, and watched
  `rolloutPercentage` climb through real intermediate values (10% → 34% → 79%) via repeated real
  `GET` calls as the real background scheduler ticked, landing at exactly 100% with all four ramp
  fields cleared once the duration fully elapsed — no manual intervention anywhere in the loop.
  Also covered by integration tests using `runRolloutRampTick()` directly with an explicit `now`
  (exported separately from the interval wrapper specifically so tests don't have to wait on a
  real 30-second tick), including cancelling a ramp mid-flight and confirming the percentage stays
  wherever it had already reached rather than reverting.

No dashboard UI for any of these three yet — `api.apps.updateAutoRollbackConfig` /
`api.releases.{startRamp,cancelRamp}` are wired in `lib/api.ts` for when there is.

## Canary/QA device allowlist

Completes a feature that was only ever half-built: `packages/db/src/schema.ts` declared a
`rollout_rules` table with `"allowlist"`/`"custom_key"` rule types from the start, but nothing in
the server ever read or wrote it — `check-for-update` only ever consulted the flat
`releases.rolloutPercentage` column. `packages/server/src/lib/rolloutRules.ts` is the missing
read/write layer for the `"allowlist"` case: `GET/POST /releases/:releaseId/allowlist`,
`DELETE /releases/:releaseId/allowlist/:deviceId` (CLI: `beacon releases allowlist
add/list/remove`; dashboard: a "Canary allowlist" dialog on the release detail page —
`apps/dashboard/components/allowlist-dialog.tsx` — with an add-by-device-id form and a
remove-per-row list, badge-counted on the trigger button).

The actual targeting logic lives in `@beacon/core`'s new `isReleaseAvailableToDevice`
(`packages/core/src/rollout.ts`), layered on top of the existing `assignRollout` rather than
replacing it: an allowlisted device always sees the release, *including* at `rolloutPercentage: 0`
— a genuine hidden canary, not just an early slice of the same percentage bucket. A non-allowlisted
device falls through to the exact same deterministic percentage bucketing as before. Wired into
`deviceApi.ts`'s `check-for-update` loop per-candidate (not just for whatever release percentage
rollout would have picked), specifically so a 0%-rollout canary release is still reachable by its
intended testers. `"custom_key"` (targeting by an app-supplied attribute rather than raw device id)
is deliberately left unimplemented — the schema has room for it, but no client-side attribute to
key off of has been designed yet.

Verified live end-to-end via the CLI against the real running server: added two device ids to a
real release's allowlist, listed them back, removed one, confirmed the list updated — and covered
by an integration test that a genuinely 0%-rollout release is offered to an allowlisted device via
a real `check-for-update` call while a non-allowlisted device correctly sees `updateAvailable:
false`, with removal correctly reverting to that same "hidden" behavior. The dashboard dialog was
verified live in a real browser too: opened it on a real (rolled-back, 0%-rollout) release, added a
device id, watched it appear in the list and the trigger button pick up a `(1)` count badge,
removed it, and confirmed both the list and the button reverted to their empty state.

## QA version-switcher modal

Completes another feature that was only ever half-built: `qa_test_sessions`
(`packages/db/src/schema/bundling/*.ts`) and the dashboard's Test Lab tab (create a session, mark
it passed/failed) existed since early in this project, and this file's own module doc comment
(`packages/server/src/routes/qaSessions.ts`) always described the intent — "lets a tester load a
not-yet-rolled-out release inside the app... via the RN SDK's 'preview' mode" — but that preview
mode never actually existed anywhere in the SDK. This closes that gap by wiring `qa_test_sessions`
into the canary allowlist mechanism above (reused, not reimplemented) and adding the three
device-facing endpoints and SDK methods a real in-app switcher needs.

**Mechanism**: creating a QA session (dashboard's Test Lab tab, or `POST
/releases/:releaseId/qa-sessions`) now also calls `addToAllowlist` for that tester's device — an
invitation to test a release is a real, actionable allowlist entry from the moment it's created, not
just a row a tester's device has no way to act on. Three new device-facing routes
(`packages/server/src/routes/qaPreview.ts`, `X-Beacon-Key`-authed, same as `check-for-update`):
`POST /qa-preview/list` (every release this device has a real invitation for — never "every release
in the app"; there is no such listing capability anywhere in Beacon's device-facing API, by design),
`POST /qa-preview/fetch` (the exact release, bypassing its `rolloutPercentage` and channel/label
progression entirely — refused with 403 for a device with no invitation), and `POST
/qa-preview/feedback` (a tester's own pass/fail verdict + note, scoped so a device can only ever
touch its own session).

**SDK**: `BeaconUpdater.listQaPreviews()` / `.fetchQaPreview(releaseId)` /
`.submitQaFeedback(sessionId, status, feedback?)` wrap those three routes — `fetchQaPreview`
resolves the same `UpdateInfo` shape `checkForUpdate` does, so it plugs straight into the existing
`downloadUpdate()`/`applyUpdate()` pair rather than needing a parallel download/apply pipeline.
`<BeaconQaSwitcherModal visible={...} onClose={...} />` (`src/QaVersionSwitcher.tsx`) is a
ready-made UI on top of those three methods: lists invited releases, "Preview this build"
downloads+applies immediately (the app restarts to boot it), and — as a deliberately separate step,
since an immediate apply tears the process down before any "how did that go" prompt could ever
render — reopening the modal afterward offers "Report result" for a pass/fail + optional note.
Deliberately not wired into `<BeaconUpdaterProvider>`: this is an opt-in, internal-only surface
(wire it behind a debug menu / hidden gesture / build-flavor check), not part of the normal update
flow every app user goes through. Demoed in `examples/react-native-app`'s `HomeScreen.tsx` behind a
plain "QA preview builds" button (a real app would gate it, not show it to everyone).

**Verified live end-to-end against the real running server, no shortcuts**: deployed a real release
at 0% rollout via the CLI, invited a real device id to test it via the dashboard's actual
`POST /releases/:id/qa-sessions` route, and confirmed directly against the database that this alone
created a real `rollout_rules` allowlist row — no separate action needed. Using a real device API
key: `qa-preview/list` correctly returned that one session for the invited device and an empty list
for an unrelated device id; `qa-preview/fetch` returned the real bundle URL/hash/author for the
invited device and a 403 for an uninvited one; a normal `check-for-update` call for an uninvited
device on the same channel still correctly reported `updateAvailable: false` — the QA path is a
genuinely separate, additive way in, not a change to the main one. `qa-preview/feedback` was
refused for a device impersonating a different `testerDeviceId` and accepted for the real one, and
the resulting `passed` status with real feedback text showed up immediately in the dashboard's Test
Lab tab — the same row, not a shadow copy. Three new integration tests lock this in, re-verified
passing (44 tests total, up from 41) against fresh Postgres, a real MySQL 8 container, and a fresh
SQLite database — no new migrations needed for any of it, since `qa_test_sessions` and
`rollout_rules` already existed and just needed to be wired together.

**Update — this has now ALSO been run live on a real physical Android device** (Samsung Galaxy A14,
`SM-A145F`, Android 15), not just typechecked — the first execution of this specific component
anywhere outside a typechecker. See the root README's "Verified live, the genuine end-to-end
product, on that real device" section for the full narrative (real device build/link environment
issues found and fixed along the way, none of them specific to this modal's own code). The short
version: a real operator-created invitation appeared correctly in the modal's list (`#2 ·
production`, real description, "Pending" status), and tapping "Report result" → "Looks good"
recorded real feedback (`status: "passed"`) on the exact row the dashboard's Test Lab tab reads —
confirmed by querying the API directly afterward. The "preview this build" download+verify+apply
path reuses `downloadUpdate`/`applyUpdate` unchanged, so it inherits that same real-device
verification directly rather than needing a separate proof.

## Per-app team members

`GET/POST /apps/:appId/members`, `DELETE /apps/:appId/members/:userId` — additive, per-app
collaborator roles on top of a user's existing org-wide role (see `packages/db/src/schema.ts`'s
`appMembers` comment for why this is a separate table rather than folded into the org-wide
`users.role`). Narrows access for a multi-team org running several apps; it can never widen access
across orgs — every route re-checks the target app's `orgId` and the target user's `orgId` before
touching anything. Verified live: added a second real org member to one app as `admin`, listed
it back, confirmed adding a user from outside the org correctly 404s, then removed the membership
and confirmed the list emptied again. Dashboard UI now included too (`apps/dashboard/app/
(dashboard)/apps/[appId]/team/page.tsx`, linked from the app sidebar) — an "Add member" dialog that
picks from *existing* org members (distinct from `/settings/team`'s invite dialog, which creates a
brand-new account), and a table with a `Remove` action per row. Verified live in a real browser
against the real dev server: added a real second org member as `admin`, saw them appear in the
table, removed them, watched the table return to its empty state.

## Device id strategy

`checkForUpdate`/`downloadUpdate`/`applyUpdate` all need a stable per-device id
(`CheckForUpdateRequestSchema.deviceId`). Two supported strategies — pick one:

1. **Default: native-generated-and-persisted UUID.** If `BeaconUpdaterConfig.getDeviceId` is
   omitted, the SDK calls `NativeBeaconUpdater.getOrCreateDeviceId()`, which generates a random
   UUID on first call and persists it in native storage (iOS: a file under
   `Application Support/BeaconUpdater/`; Android: `SharedPreferences`). Survives app restarts and
   updates, **not** reinstalls (same tradeoff as any app-storage-backed id — e.g.
   `expo-application`'s own device id has this same property).

2. **Inject your own.** Pass `getDeviceId: () => Promise<string>` in `configure()` if your app
   already persists a stable id (e.g. via `@react-native-async-storage/async-storage`, MMKV, or
   an existing analytics SDK) and you'd rather reuse it than have Beacon maintain a second one.
   `@beacon/sdk-react-native` deliberately does **not** depend on AsyncStorage itself (it isn't a
   RN core package and pulling it in as a hard dependency would force every consumer to install
   it even if they'd rather inject their own id) — this is why the choice is exposed as an
   injection point rather than baked in one way.

The resolved id is cached for the lifetime of the JS `BeaconUpdater` singleton after the first
call (`checkForUpdate` -> `downloadUpdate` -> `applyUpdate` all reuse it without re-invoking
native storage or your resolver each time).

## Crash-aware rollback contract

The mechanism: after `applyUpdate` commits a new bundle, native arms a **boot-health flag**
recording the new release's `label`/`releaseId` and the *previous* bundle's path as the
last-known-good fallback. Every cold launch while that flag is armed increments a
**boot-attempt counter**; reaching `BOOT_FAILURE_THRESHOLD` (`src/constants.ts`, currently `2` —
matching the CodePush/Expo Updates convention that a single failed boot could be a fluke, e.g. an
OS-initiated background kill, so only the *second* consecutive failure trips the rollback)
without the flag ever being cleared means native reverts to the last-known-good bundle and queues
a `crash_detected` report.

The flag is cleared by exactly one thing: **`BeaconUpdater.notifyAppReady()`**. Call it once,
from your root component's mount effect, once your UI is confirmed interactive:

```tsx
function App() {
  useEffect(() => {
    void BeaconUpdater.notifyAppReady();
  }, []);
  return <YourApp />;
}
```

`notifyAppReady()` waits `bootAckDelayMs` (default `AUTO_ROLLBACK_BOOT_ACK_DELAY_MS` = 3000ms,
configurable in `configure()`) before acking, on purpose — a `useEffect` firing only proves JS
*scheduled* the ack, not that the UI is actually healthy (a suspended promise chain or a render
loop could still let the effect run once). The delay gives a newly-applied, subtly-broken bundle
a real window to crash before being marked "safe" — the app must stay alive and keep this timer
running for the full delay.

**What "revert" means natively is only specified, not built** — see "What's verified" above.
Conceptually: native copies the last-known-good bundle file back over the active bundle path and
clears the boot-health flag, *before* JS gets a chance to run on that (fatal) launch — which is
why the boot check has to happen from `AppDelegate`/`MainApplication.onCreate()` (see the
`performBootCheck` TODOs in both native files), not from the native module's own lazy `init`.

**Queue-and-flush when offline**: the native side persists the queued `crash_detected` report to
disk (it may be reverting *because* JS never got to run at all, so it can't rely on JS to persist
anything). `BeaconUpdater.configure()` calls `flushPendingCrashReport()` once, fire-and-forget,
which peeks the queue (`getPendingCrashReport`), and only clears it (`clearPendingCrashReport`)
after a successful `POST /report-status` — so a failed report (e.g. no network yet) is safely
retried on the next `configure()` call (next app launch) or a manual `flushPendingCrashReport()`
call (e.g. wired to a `NetInfo` "back online" listener, if your app uses one).

## Native bridge contract (`src/NativeBeaconUpdater.ts`)

Full method-by-method rationale lives in that file's doc comments. Summary of the design split:

| Concern | Where | Why |
|---|---|---|
| HTTP download, streaming, progress | native | needs real file I/O + streaming; JS/bridge shouldn't buffer multi-MB responses |
| Brotli decompress + COPY/INSERT patch replay | native | CPU-bound over multi-MB buffers; genuinely benefits from native perf |
| Ed25519 signature verification | **JS** (`src/ed25519.ts`, `@noble/curves`) | cheap, single-shot, pure-computation — a native module adds ABI surface for no benefit; `@noble/curves` has zero native bindings so it runs unmodified under Hermes |
| Device id persistence | native (or injected — see above) | needs to survive process restarts; native storage is the natural place absent an injected alternative |
| Boot-health flag + crash-loop counter | native | must be evaluated at native app launch, before JS necessarily runs at all |

This follows RN's TurboModule/New-Architecture codegen conventions (`Spec extends TurboModule`,
registered via `TurboModuleRegistry.getEnforcing`) so JS call sites work unchanged whether or not
the New Architecture is enabled — see the native files' own header comments for exactly what a
"pure" New Architecture Codegen build would additionally require (generating ObjC++/Java glue via
`react-native-codegen`). The Android/iOS CI checks above verify the classic-bridge interop path
this SDK actually uses; a full Codegen-generated-base-class build is a different path that
hasn't been attempted here.

## Known gaps / suggested next steps

- No test file ships alongside `src/base64.ts`/`src/ed25519.ts` — both are pure, dependency-free
  logic and straightforward to unit test the way `packages/core/src/delta.test.ts` tests
  `applyBundlePatch` (round-trip a real `createBundleDiff` output, sign a buffer with
  `packages/core/src/signing.ts#signBundle`, and confirm `verifyBundleSignature` accepts it /
  rejects a tampered copy).
- The reload/restart mechanism for `installMode: "immediate"`/`"on_next_resume"` is real and
  verified live on **Android** (a full process restart — see "What's verified" above for why
  `ReactHost.reload()` alone was tried and rejected). **iOS** still leaves this as an open
  `TODO(project-specific)` in `BeaconUpdater.swift`/`.m` — port the same process-restart approach,
  or an iOS-idiomatic equivalent, before shipping on that platform.
- `getConstants()`'s `appVersion` reads `CFBundleShortVersionString`/`versionName` — if your app
  also cares about the build number (`CFBundleVersion`/`versionCode`) for `targetAppVersion`
  matching, that's a small, mechanical addition to both native files' `getConstants` and isn't
  included here since `CheckForUpdateRequestSchema.currentVersion` only asks for the semver
  version string.
- `useBeaconUpdate()`'s orchestration (the `AppState` wiring, the state machine in
  `BeaconUpdaterProvider.tsx`) is typechecked and built on independently-verified primitives, but
  hasn't itself been exercised in a real linked app the way the rest of the Android path has — see
  that section above.
- Promoting a release and adding a per-app member now have dashboard UI too (a "Promote to
  channel…" dialog and a per-app Team page — see their sections above), verified live in a real
  browser against the real dev server, in addition to the CLI/API paths.
- `restartApp()` is declared on iOS (`BeaconUpdater.swift`/`.m`) for API-surface parity but, like
  `applyUpdate`'s `"immediate"` case, its actual reload is the same open `TODO(project-specific)` —
  needs a real Mac to make a real choice, same as everywhere else iOS is marked this way.
