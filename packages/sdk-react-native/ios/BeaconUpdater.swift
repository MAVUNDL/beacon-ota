//
//  BeaconUpdater.swift
//  Native half of @beacon/sdk-react-native for iOS.
//
//  HONESTY NOTE (read this first): this file was written to compile against the RN native-module
//  APIs described in ../src/NativeBeaconUpdater.ts, but it has NOT been built or run — there is no
//  Xcode/CocoaPods toolchain available in this sandbox. It is careful, working-shaped Swift, not a
//  stub, but treat it as "specified, unverified" until it has gone through `pod install` + a real
//  Xcode build on a project that links it. See the package README's "What's verified vs.
//  specified-but-unbuilt" section.
//
//  Architecture note: implemented against the CLASSIC bridge (`RCTBridgeModule`/`RCTEventEmitter`
//  + the `.m` export file) rather than New-Architecture Codegen-generated ObjC++ base classes.
//  Under React Native's interop layer this still satisfies `TurboModuleRegistry.getEnforcing`
//  call sites from JS (../src/NativeBeaconUpdater.ts) on BOTH old and new architecture apps
//  without changes to this file. A "pure" New Architecture module would instead subclass a
//  Codegen-generated `NativeBeaconUpdaterSpecBase`, which requires running
//  `react-native-codegen` inside a real app/library build — that step needs a real RN project
//  and could not be run here, so this file intentionally takes the interop-layer path, which is
//  the same approach the vast majority of published third-party RN native modules use today.
//

import Foundation
// Brings RCTEventEmitter, RCTBridgeModule, RCTPromiseResolveBlock/RCTPromiseRejectBlock, etc.
// into Swift scope. Works because React-Core's podspec sets `DEFINES_MODULE = YES`, which
// CocoaPods/Xcode uses to auto-generate an Objective-C module map — confirmed via a real CI
// build (GitHub Actions macOS runner) that this file does NOT compile without it: the compiler
// reported "cannot find type 'RCTEventEmitter' in scope" and a cascade of related errors from
// every `@objc`/RN-bridge-typed signature in this file until this import was added.
import React

// MARK: - Beacon Delta Format v1 (must mirror packages/core/src/delta.ts EXACTLY)

private enum BeaconDeltaError: Error, LocalizedError {
  case badMagic
  case sizeMismatch(expected: Int, actual: Int)
  case truncated
  case unknownOpType(UInt8)
  case reconstructedSizeMismatch(expected: Int, actual: Int)
  case brotliNotLinked

  var errorDescription: String? {
    switch self {
    case .badMagic:
      return "Beacon delta patch: bad magic header — patch is corrupt or wrong format"
    case .sizeMismatch(let expected, let actual):
      return "Beacon delta patch: old bundle size mismatch (patch expects \(expected) bytes, got \(actual)) — patch was likely built from a different base release"
    case .truncated:
      return "Beacon delta patch: truncated patch stream"
    case .unknownOpType(let type):
      return "Beacon delta patch: unknown op type \(type)"
    case .reconstructedSizeMismatch(let expected, let actual):
      return "Beacon delta patch: reconstructed size \(actual) does not match expected \(expected)"
    case .brotliNotLinked:
      return "Beacon delta patch: no Brotli decoder is linked into this build — see the README's " +
        "'Native brotli dependency' section (BeaconUpdater.podspec needs a Brotli pod added)"
    }
  }
}

/// Seam for the one genuinely-missing native dependency: this SDK cannot vendor/link a Brotli
/// decoder itself (no CocoaPods/SPM resolution can run in this sandbox), so this protocol
/// documents exactly the one call a real build needs to wire up.
///
/// TODO(native dependency — required before this module actually works):
///   1. Add a Brotli pod to `BeaconUpdater.podspec`, e.g.:
///        s.dependency 'brotli', '~> 1.1'     # or vendor google/brotli via SPM and bridge it
///   2. Replace `BrotliNotLinkedDecoder` below with a thin wrapper calling that pod's C API
///      (`BrotliDecoderDecompress` from `<brotli/decode.h>` is the whole surface needed — a
///      single-shot decompress, since patches are read fully into memory already).
///   3. iOS's own `Compression` framework (`compression_decode_buffer`) does NOT support Brotli
///      (only LZFSE/LZ4/LZMA/zlib) — it cannot be used here, which is why an external dependency
///      is unavoidable.
private protocol BrotliDecoding {
  func decompress(_ input: Data) throws -> Data
}

private struct BrotliNotLinkedDecoder: BrotliDecoding {
  func decompress(_ input: Data) throws -> Data {
    throw BeaconDeltaError.brotliNotLinked
  }
}

private enum BeaconDelta {
  static let magic: [UInt8] = Array("BDF1".utf8)
  static let headerSize = 16
  static let opCopy: UInt8 = 0
  static let opInsert: UInt8 = 1

  /// Replays the exact COPY/INSERT op stream `packages/core/src/delta.ts#applyBundlePatch`
  /// writes. This half — everything after brotli-decompression — is fully real, working logic,
  /// not a stub: given decompressed `raw` bytes it deterministically reconstructs the new bundle.
  static func applyOps(raw: Data, oldBuf: Data) throws -> Data {
    guard raw.count >= headerSize, Array(raw.prefix(4)) == magic else {
      throw BeaconDeltaError.badMagic
    }
    let oldSize = Int(readUInt32LE(raw, at: 4))
    let newSize = Int(readUInt32LE(raw, at: 8))
    let opCount = Int(readUInt32LE(raw, at: 12))

    guard oldSize == oldBuf.count else {
      throw BeaconDeltaError.sizeMismatch(expected: oldSize, actual: oldBuf.count)
    }

    var out = Data(capacity: newSize)
    var readPos = headerSize

    for _ in 0..<opCount {
      guard readPos + 1 <= raw.count else { throw BeaconDeltaError.truncated }
      let opType = raw[raw.startIndex + readPos]
      readPos += 1

      if opType == opCopy {
        guard readPos + 8 <= raw.count else { throw BeaconDeltaError.truncated }
        let oldOffset = Int(readUInt32LE(raw, at: readPos))
        let length = Int(readUInt32LE(raw, at: readPos + 4))
        readPos += 8
        guard oldOffset + length <= oldBuf.count else { throw BeaconDeltaError.truncated }
        out.append(oldBuf.subdata(in: (oldBuf.startIndex + oldOffset)..<(oldBuf.startIndex + oldOffset + length)))
      } else if opType == opInsert {
        guard readPos + 4 <= raw.count else { throw BeaconDeltaError.truncated }
        let length = Int(readUInt32LE(raw, at: readPos))
        readPos += 4
        guard readPos + length <= raw.count else { throw BeaconDeltaError.truncated }
        out.append(raw.subdata(in: (raw.startIndex + readPos)..<(raw.startIndex + readPos + length)))
        readPos += length
      } else {
        throw BeaconDeltaError.unknownOpType(opType)
      }
    }

    guard out.count == newSize else {
      throw BeaconDeltaError.reconstructedSizeMismatch(expected: newSize, actual: out.count)
    }
    return out
  }

  private static func readUInt32LE(_ data: Data, at offset: Int) -> UInt32 {
    let base = data.startIndex + offset
    return UInt32(data[base])
      | (UInt32(data[base + 1]) << 8)
      | (UInt32(data[base + 2]) << 16)
      | (UInt32(data[base + 3]) << 24)
  }
}

// MARK: - Persisted metadata

/// On-disk record of everything the native side needs to survive process restarts: which
/// bundle is active, the crash-aware-rollback boot-health flag, and any queued crash report.
/// A plain JSON file rather than `UserDefaults`/Keychain for the bulk of this — it's not
/// sensitive, and a file is trivially inspectable while debugging a broken update.
private struct BeaconMetadata: Codable {
  var currentBundleLabel: Int = 0
  var deviceId: String? = nil

  // Boot-health tracking (crash-aware rollback) — see README "Crash-aware rollback contract".
  var pendingVerificationLabel: Int? = nil
  var pendingVerificationReleaseId: String? = nil
  var previousGoodBundlePath: String? = nil
  var previousGoodBundleLabel: Int = 0
  var bootAttempt: Int = 0

  // Crash report queue (flushed by JS via getPendingCrashReport/clearPendingCrashReport).
  var pendingCrashReleaseId: String? = nil
  var pendingCrashLabel: Int? = nil
  var pendingCrashOccurredAt: Double? = nil
}

@objc(BeaconUpdater)
class BeaconUpdater: RCTEventEmitter {

  private let fileManager = FileManager.default
  private let metadataLock = NSLock()
  private var downloadTasks: [String: URLSessionDataTask] = [:]
  private var downloadDelegates: [String: ProgressDelegate] = [:]

  /// Swap this for a real decoder once a Brotli dependency is linked — see `BrotliDecoding` above.
  private let brotli: BrotliDecoding = BrotliNotLinkedDecoder()

  override static func requiresMainQueueSetup() -> Bool { false }

  override func supportedEvents() -> [String]! {
    return ["BeaconUpdater/downloadProgress"]
  }

  // MARK: - Paths
  //
  // TODO(project-specific — required before this module actually works): where the "active
  // bundle" lives depends on how this app boots its JS bundle. The stock RN template bakes
  // `main.jsbundle` into the read-only app bundle at build time, which OTA updates can never
  // overwrite. Making OTA updates possible at all means the app's `AppDelegate` must instead
  // point `RCTBundleURLProvider`/the bridge's `sourceURLForBridge:` at a *writable* path that
  // defaults to the baked-in bundle until an update has been applied — this is exactly the
  // AppDelegate change CodePush and Expo Updates each require of every host app. That change
  // lives in the *host app's* AppDelegate, not in this SDK package, so it's out of scope for
  // these files — flagged here so it isn't missed.
  private func supportDirectory() -> URL {
    let dir = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("BeaconUpdater", isDirectory: true)
    if !fileManager.fileExists(atPath: dir.path) {
      try? fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir
  }

  private var activeBundlePath: String { supportDirectory().appendingPathComponent("bundle-current.js").path }
  private var metadataPath: String { supportDirectory().appendingPathComponent("metadata.json").path }
  private var deviceIdPath: String { supportDirectory().appendingPathComponent("device-id").path }

  private func stagingPath(_ suffix: String) -> String {
    supportDirectory().appendingPathComponent("staged-\(UUID().uuidString)-\(suffix).js").path
  }

  // MARK: - Metadata I/O

  private func readMetadata() -> BeaconMetadata {
    metadataLock.lock(); defer { metadataLock.unlock() }
    guard let data = fileManager.contents(atPath: metadataPath),
          let decoded = try? JSONDecoder().decode(BeaconMetadata.self, from: data) else {
      return BeaconMetadata()
    }
    return decoded
  }

  private func writeMetadata(_ metadata: BeaconMetadata) {
    metadataLock.lock(); defer { metadataLock.unlock() }
    guard let data = try? JSONEncoder().encode(metadata) else { return }
    fileManager.createFile(atPath: metadataPath, contents: data)
  }

  // MARK: - Boot-time crash-aware rollback
  //
  // TODO(project-specific — required for the rollback to actually take effect in time): call
  // `BeaconUpdater.performBootCheck()` from `AppDelegate.application(_:didFinishLaunchingWithOptions:)`
  // BEFORE the bridge/JS bundle is chosen, not from this module's own lazy `init` (a TurboModule
  // only initializes on first JS-side access, which is too late to swap the bundle file out from
  // under this launch). Exposed as a plain class method for exactly that reason.
  @objc static func performBootCheck() {
    BeaconUpdater().performBootCheckInstance()
  }

  private func performBootCheckInstance() {
    var metadata = readMetadata()
    guard let pendingLabel = metadata.pendingVerificationLabel else { return } // nothing awaiting verification

    metadata.bootAttempt += 1
    // BOOT_FAILURE_THRESHOLD in ../src/constants.ts — keep these in sync.
    let bootFailureThreshold = 2
    guard metadata.bootAttempt >= bootFailureThreshold else {
      writeMetadata(metadata)
      return
    }

    // Revert: restore the last-known-good bundle over the active slot.
    if let lastGood = metadata.previousGoodBundlePath, fileManager.fileExists(atPath: lastGood) {
      try? fileManager.removeItem(atPath: activeBundlePath)
      try? fileManager.copyItem(atPath: lastGood, toPath: activeBundlePath)
    }

    metadata.pendingCrashReleaseId = metadata.pendingVerificationReleaseId
    metadata.pendingCrashLabel = pendingLabel
    metadata.pendingCrashOccurredAt = Date().timeIntervalSince1970 * 1000
    metadata.currentBundleLabel = metadata.previousGoodBundleLabel
    metadata.pendingVerificationLabel = nil
    metadata.pendingVerificationReleaseId = nil
    metadata.previousGoodBundlePath = nil
    metadata.bootAttempt = 0
    writeMetadata(metadata)
  }

  // MARK: - Spec: getConstants
  //
  // NOTE: the JS `Spec.getConstants()` (../src/NativeBeaconUpdater.ts) is a reserved TurboModule
  // method name that RN's bridge maps to this class's `constantsToExport()` under the classic
  // bridge (what this file implements) or to Codegen's generated constants accessor under a full
  // New Architecture build — in neither case is it a method you export yourself via
  // `RCT_EXTERN_METHOD`/`@ReactMethod` (see BeaconUpdater.m, which deliberately omits it).
  // CORRECTION (found via a real CI build — see this file's header comment): `RCTEventEmitter`
  // DOES already declare/implement `constantsToExport` itself (returning nil by default), so this
  // must be `override`, not a fresh `@objc` declaration as originally assumed from documentation
  // alone.
  @objc override func constantsToExport() -> [AnyHashable: Any]! {
    let metadata = readMetadata()
    return [
      "currentBundleLabel": metadata.currentBundleLabel,
      "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0",
      "pendingBundlePath": metadata.pendingVerificationLabel != nil ? activeBundlePath : NSNull(),
    ]
  }

  // MARK: - Spec: getCurrentBundleLabel
  //
  // Deliberately NOT read from `constantsToExport()` above — ported from the Android side after a
  // real bug found by live-testing there (see BeaconUpdaterModule.kt's copy of this comment and
  // NativeBeaconUpdater.ts's spec doc for the full story): RN's bridge evaluates
  // `constantsToExport()`/`getConstants()` exactly once, at module init, and caches it in JS —
  // correct for `appVersion` but wrong for `currentBundleLabel`, which `commitStagedBundle` mutates
  // mid-session for `installMode: "on_next_restart"`/`"on_next_resume"`. `readMetadata()` here
  // already re-reads from disk on every call (unlike the JS-side caching this works around), so
  // this method is a thin, always-fresh wrapper around it.
  @objc func getCurrentBundleLabel(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(readMetadata().currentBundleLabel)
  }

  // MARK: - Spec: device id

  @objc func getOrCreateDeviceId(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    if let existing = try? String(contentsOfFile: deviceIdPath, encoding: .utf8), !existing.isEmpty {
      resolve(existing)
      return
    }
    let newId = UUID().uuidString
    do {
      try newId.write(toFile: deviceIdPath, atomically: true, encoding: .utf8)
      resolve(newId)
    } catch {
      reject("BEACON_DEVICE_ID_ERROR", "Failed to persist device id", error)
    }
  }

  // MARK: - Spec: downloadFile

  @objc func downloadFile(_ url: String, requestId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let sourceURL = URL(string: url) else {
      reject("BEACON_BAD_URL", "Invalid download URL: \(url)", nil)
      return
    }

    let destPath = stagingPath("download")
    let delegate = ProgressDelegate(
      requestId: requestId,
      destPath: destPath,
      onProgress: { [weak self] bytesWritten, contentLength in
        self?.sendEvent(withName: "BeaconUpdater/downloadProgress", body: [
          "requestId": requestId,
          "bytesWritten": bytesWritten,
          "contentLength": contentLength,
        ])
      },
      onComplete: { [weak self] result in
        self?.downloadTasks.removeValue(forKey: requestId)
        self?.downloadDelegates.removeValue(forKey: requestId)
        switch result {
        case .success(let size):
          resolve(["path": destPath, "size": size])
        case .failure(let error):
          reject("BEACON_DOWNLOAD_FAILED", error.localizedDescription, error)
        }
      }
    )
    downloadDelegates[requestId] = delegate
    let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
    let task = session.dataTask(with: sourceURL)
    downloadTasks[requestId] = task
    task.resume()
  }

  // MARK: - Spec: applyDiffPatch / applyFullBundle

  @objc func applyDiffPatch(_ patchFilePath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    do {
      guard let patchData = fileManager.contents(atPath: patchFilePath) else {
        throw BeaconDeltaError.truncated
      }
      guard let oldBuf = fileManager.contents(atPath: activeBundlePath) else {
        throw BeaconDeltaError.sizeMismatch(expected: -1, actual: 0)
      }
      let raw = try brotli.decompress(patchData)
      let newBundle = try BeaconDelta.applyOps(raw: raw, oldBuf: oldBuf)

      let stagedPath = stagingPath("staged-diff")
      fileManager.createFile(atPath: stagedPath, contents: newBundle)
      resolve(["stagedPath": stagedPath, "size": newBundle.count])
    } catch {
      reject("BEACON_PATCH_APPLY_FAILED", error.localizedDescription, error)
    }
  }

  @objc func applyFullBundle(_ bundleFilePath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    do {
      guard let data = fileManager.contents(atPath: bundleFilePath) else {
        throw BeaconDeltaError.truncated
      }
      let stagedPath = stagingPath("staged-full")
      fileManager.createFile(atPath: stagedPath, contents: data)
      resolve(["stagedPath": stagedPath, "size": data.count])
    } catch {
      reject("BEACON_STAGE_FAILED", error.localizedDescription, error)
    }
  }

  // MARK: - Spec: readStagedBundle / commitStagedBundle / discardStagedBundle

  @objc func readStagedBundle(_ stagedPath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let data = fileManager.contents(atPath: stagedPath) else {
      reject("BEACON_READ_FAILED", "No staged bundle at \(stagedPath)", nil)
      return
    }
    resolve(data.base64EncodedString())
  }

  @objc func commitStagedBundle(_ stagedPath: String, releaseId: String, label: NSNumber, installMode: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    do {
      var metadata = readMetadata()

      // Preserve the currently-active bundle as the rollback target BEFORE overwriting it.
      let previousGoodPath = supportDirectory().appendingPathComponent("bundle-last-good.js").path
      if fileManager.fileExists(atPath: activeBundlePath) {
        try? fileManager.removeItem(atPath: previousGoodPath)
        try fileManager.copyItem(atPath: activeBundlePath, toPath: previousGoodPath)
      }

      try? fileManager.removeItem(atPath: activeBundlePath)
      try fileManager.moveItem(atPath: stagedPath, toPath: activeBundlePath)

      metadata.previousGoodBundlePath = previousGoodPath
      metadata.previousGoodBundleLabel = metadata.currentBundleLabel
      metadata.currentBundleLabel = label.intValue
      metadata.pendingVerificationLabel = label.intValue
      metadata.pendingVerificationReleaseId = releaseId
      metadata.bootAttempt = 0
      writeMetadata(metadata)

      switch installMode {
      case "immediate":
        resolve(NSNull())
        DispatchQueue.main.async {
          // TODO(project-specific): trigger an app reload. Two common approaches:
          //   1. `RCTTriggerReloadCommandListeners("Beacon OTA update applied")` (needs
          //      `<React/RCTReloadCommand.h>` imported and is the mechanism RN's own dev-menu
          //      "Reload" uses) — reloads JS but not the whole native process.
          //   2. A full process relaunch (e.g. the approach `react-native-restart` /
          //      `ProcessPhoenix`-style libraries use) if the app needs native state reset too.
          //   Left as a TODO because the right choice is app-specific and neither can be
          //   exercised without a real linked project.
        }
      case "on_next_restart":
        resolve(NSNull())
      case "on_next_resume":
        resolve(NSNull())
        // TODO(project-specific): register a one-shot `UIApplication.didBecomeActiveNotification`
        // observer here that triggers the same reload path as `"immediate"` above, then removes
        // itself. Omitted because it depends on the same reload-mechanism choice as above.
      default:
        resolve(NSNull())
      }
    } catch {
      reject("BEACON_COMMIT_FAILED", error.localizedDescription, error)
    }
  }

  @objc func discardStagedBundle(_ stagedPath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    try? fileManager.removeItem(atPath: stagedPath)
    resolve(NSNull())
  }

  // MARK: - Spec: restartApp
  //
  // Ported from Android's real, live-verified `restartApp()` so the JS-level API surface matches
  // across platforms — a standalone, callable-anytime restart for a host app that staged an update
  // with `"on_next_restart"`/`"on_next_resume"` and wants to let the user decide *when* to actually
  // restart (e.g. a custom "Update ready" banner's button). The underlying reload mechanism is NOT
  // wired here yet, for the same reason `commitStagedBundle`'s `"immediate"` case above isn't: the
  // right choice needs a real linked project to exercise, unavailable in this environment.
  @objc func restartApp(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(NSNull())
    DispatchQueue.main.async {
      // TODO(project-specific): see commitStagedBundle's "immediate" case above for the two
      // options and why neither is wired here.
    }
  }

  // MARK: - Spec: markBootSuccessful / revertToLastGoodBundle

  @objc func markBootSuccessful(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    var metadata = readMetadata()
    metadata.pendingVerificationLabel = nil
    metadata.pendingVerificationReleaseId = nil
    metadata.bootAttempt = 0
    writeMetadata(metadata)
    resolve(NSNull())
  }

  @objc func revertToLastGoodBundle(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    var metadata = readMetadata()
    guard let lastGood = metadata.previousGoodBundlePath, fileManager.fileExists(atPath: lastGood) else {
      reject("BEACON_NO_ROLLBACK_TARGET", "No last-known-good bundle recorded", nil)
      return
    }
    do {
      try? fileManager.removeItem(atPath: activeBundlePath)
      try fileManager.copyItem(atPath: lastGood, toPath: activeBundlePath)
      metadata.currentBundleLabel = metadata.previousGoodBundleLabel
      metadata.pendingVerificationLabel = nil
      metadata.pendingVerificationReleaseId = nil
      metadata.bootAttempt = 0
      writeMetadata(metadata)
      resolve(NSNull())
    } catch {
      reject("BEACON_REVERT_FAILED", error.localizedDescription, error)
    }
  }

  // MARK: - Spec: pending crash report queue

  @objc func getPendingCrashReport(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let metadata = readMetadata()
    guard let releaseId = metadata.pendingCrashReleaseId,
          let label = metadata.pendingCrashLabel,
          let occurredAt = metadata.pendingCrashOccurredAt else {
      resolve(NSNull())
      return
    }
    resolve(["releaseId": releaseId, "label": label, "occurredAt": occurredAt])
  }

  @objc func clearPendingCrashReport(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    var metadata = readMetadata()
    metadata.pendingCrashReleaseId = nil
    metadata.pendingCrashLabel = nil
    metadata.pendingCrashOccurredAt = nil
    writeMetadata(metadata)
    resolve(NSNull())
  }

  // MARK: - NativeEventEmitter plumbing (required by TurboModule Spec)
  //
  // CORRECTION (found via a real CI build): `RCTEventEmitter` already implements both of these
  // with the exact selectors below — including `removeListeners:` taking a C `double`, not
  // `NSNumber` as originally (wrongly) assumed here. Both must be `override` and call `super` to
  // preserve RCTEventEmitter's real listener-count bookkeeping (used internally to gate whether
  // `sendEvent` actually does anything) rather than silently no-op it.

  @objc override func addListener(_ eventName: String) {
    super.addListener(eventName)
  }

  @objc override func removeListeners(_ count: Double) {
    super.removeListeners(count)
  }
}

// MARK: - Streaming download delegate

private final class ProgressDelegate: NSObject, URLSessionDataDelegate {
  private let requestId: String
  private let destPath: String
  private let onProgress: (Int, Int) -> Void
  private let onComplete: (Result<Int, Error>) -> Void
  private var outputStream: OutputStream?
  private var bytesWritten = 0
  private var contentLength = -1

  init(requestId: String, destPath: String, onProgress: @escaping (Int, Int) -> Void, onComplete: @escaping (Result<Int, Error>) -> Void) {
    self.requestId = requestId
    self.destPath = destPath
    self.onProgress = onProgress
    self.onComplete = onComplete
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    contentLength = Int(response.expectedContentLength)
    outputStream = OutputStream(toFileAtPath: destPath, append: false)
    outputStream?.open()
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    _ = data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) -> Int in
      guard let base = bytes.bindMemory(to: UInt8.self).baseAddress else { return 0 }
      return outputStream?.write(base, maxLength: data.count) ?? 0
    }
    bytesWritten += data.count
    onProgress(bytesWritten, contentLength)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    outputStream?.close()
    if let error = error {
      onComplete(.failure(error))
    } else {
      onComplete(.success(bytesWritten))
    }
  }
}
