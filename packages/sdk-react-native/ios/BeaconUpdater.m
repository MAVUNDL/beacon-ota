//
//  BeaconUpdater.m
//  Objective-C export shim for BeaconUpdater.swift.
//
//  Swift classes are not visible to React Native's bridge on their own — RN discovers native
//  modules via Objective-C runtime introspection (`RCT_EXTERN_MODULE`/`RCT_EXTERN_METHOD`), so
//  every Swift `RCTEventEmitter`/`RCTBridgeModule` needs a matching `.m` file like this one. This
//  is the standard pattern for a Swift-implemented classic-bridge RN native module (the same one
//  `npx react-native-community-cli-plugin` and most third-party Swift RN modules use) — see
//  https://reactnative.dev/docs/native-modules-ios#exporting-swift.
//
//  NOTE: the method selectors below must exactly match `BeaconUpdater.swift`'s `@objc` method
//  signatures (Swift's Obj-C interop renames `resolver:`/`rejecter:` external labels verbatim).
//  This has NOT been compiled — no Xcode toolchain in this sandbox. Verify selector names against
//  the generated `-Swift.h` header the first time this is built in a real project.
//

#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(BeaconUpdater, RCTEventEmitter)

// NOTE: `getConstants` is intentionally NOT listed here — it's a reserved name RN's bridge maps
// to `constantsToExport` (see BeaconUpdater.swift), not a method exported via
// `RCT_EXTERN_METHOD`. Exporting it here as well would create a duplicate/conflicting selector.

RCT_EXTERN_METHOD(getOrCreateDeviceId:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(downloadFile:(NSString *)url
                  requestId:(NSString *)requestId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(applyDiffPatch:(NSString *)patchFilePath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(applyFullBundle:(NSString *)bundleFilePath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(readStagedBundle:(NSString *)stagedPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(commitStagedBundle:(NSString *)stagedPath
                  releaseId:(NSString *)releaseId
                  label:(nonnull NSNumber *)label
                  installMode:(NSString *)installMode
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(discardStagedBundle:(NSString *)stagedPath
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(markBootSuccessful:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(revertToLastGoodBundle:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(getPendingCrashReport:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearPendingCrashReport:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(addListener:(NSString *)eventName)

// Must be `NSNumber *`, not a raw `double` — the Swift implementation's real (auto-bridged)
// Objective-C signature takes `NSNumber *`, and RN's old-bridge argument marshaling builds its
// NSInvocation from THIS declared type. A `double` here would encode the wrong argument size/type
// for that invocation and misbehave at runtime even though nothing here fails to compile (found
// by manually cross-checking every RCT_EXTERN_METHOD against BeaconUpdater.swift's real @objc
// signatures — the Swift compiler has no way to catch a mismatch between this forward declaration
// and the real implementation, since this file and BeaconUpdater.swift compile independently).
RCT_EXTERN_METHOD(removeListeners:(nonnull NSNumber *)count)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

@end
