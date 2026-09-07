# Feature comparison: Beacon vs. Hot Updater vs. Stallion

Beacon starts from Hot Updater's self-hosted, plugin-based model and folds in the
release-management features that make Stallion's hosted product feel more complete, while
staying open-source and self-hostable (nothing calls home).

| Feature | Hot Updater | Stallion | Beacon |
|---|---|---|---|
| Self-hosted | ✅ | ❌ (hosted SaaS) | ✅ |
| Open source | ✅ | ❌ | ✅ |
| Full bundle OTA updates | ✅ | ✅ | ✅ |
| **Binary-diff patch updates** (smaller downloads) | ❌ | ✅ (~98% smaller) | ✅ (`@beacon/core` delta codec — see `packages/core/src/delta.ts`) |
| Gradual rollout by percentage | ➖ (basic) | ✅ | ✅ deterministic device bucketing, monotonic ramp — `packages/core/src/rollout.ts` |
| Semver / native-version targeting | ✅ | ✅ | ✅ |
| Manual rollback | ✅ | ✅ | ✅ |
| **Crash-aware automatic rollback** | ❌ | ✅ | ✅ server-side crash-rate evaluator — `packages/core/src/autoRollback.ts` |
| **Bundle signing / integrity** | ➖ (hash only) | ✅ (AES-256, Ed25519) | ✅ Ed25519 signing of every release, verified client-side before apply |
| Real-time analytics dashboard | ➖ (basic console) | ✅ | ✅ adoption curve, crash rate, install success/fail — `/releases/:id/analytics` |
| **QA test-lab** (preview a release before rollout) | ❌ | ✅ | ✅ `qa_test_sessions` + dashboard "Test Lab" tab |
| Multiple storage backends | ✅ (plugin system) | ❌ (managed only) | ✅ `packages/providers` — local-fs (dev), S3-compatible (AWS/R2/MinIO/Supabase) |
| Team / API key management | ➖ | ✅ | ✅ orgs, roles, revocable API keys |
| CI/CD friendly | ✅ (CLI) | ✅ | ✅ `beacon deploy` CLI, scriptable, no vendor lock-in |
| Modern dashboard UI | ➖ | ✅ | ✅ Next.js 15 + Tailwind v4 + shadcn/ui |
| Pricing | Free | Free tier + usage billing | Free, self-hosted (your infra costs only) |

## What's genuinely new here vs. just copying Stallion's feature list

- The diff format (`packages/core/src/delta.ts`) is a from-scratch, dependency-free,
  unit-tested rolling-hash delta codec — not a native `bsdiff` binding — chosen specifically so
  the whole stack (server, CLI, dashboard) stays portable across any Docker base image with no
  native build step.
- Rollout bucketing is deterministic per (device, release) pair (sha256-based), so ramping
  10% → 50% → 100% never un-includes an already-included device — a subtle correctness property
  Stallion's marketing doesn't detail and that naive `Math.random()` rollout implementations get
  wrong.
- Crash-aware rollback runs server-side against a real event stream (`deployment_events`) with
  configurable sample-size and crash-rate thresholds (`AUTO_ROLLBACK_DEFAULTS` in
  `packages/shared/src/types.ts`), not a black box.

## Honest gaps vs. Stallion (not yet implemented)

- SOC 2 / formal compliance program — that's an organizational certification, not something a
  codebase can claim.
- Native-side brotli decompression and the on-device patch-apply loop are specified precisely
  (see `packages/sdk-react-native/README.md`). Both the **Android** (`./gradlew assembleDebug`,
  local) and **iOS** (`xcodebuild`, via GitHub Actions macOS CI) native modules now compile and
  link for real — both builds caught genuine bugs along the way (autolinking config, Xcode
  version, missing imports, `RCTEventEmitter` override/type mismatches) that a read-through review
  had missed. Neither has been run on an emulator/device/simulator yet, so the runtime
  download → decompress → patch-apply flow itself is still unexercised, and iOS's Brotli pod
  dependency is still unwired (Android's is wired and confirmed resolving).
- No hosted/managed offering — Beacon is self-hosted only by design.
