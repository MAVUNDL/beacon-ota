package com.beacon

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers `BeaconUpdaterModule` with the host app's `ReactNativeHost`. Autolinking (via
 * `../../react-native.config.js`) discovers this automatically for apps using the RN CLI's
 * default autolinking — no manual `MainApplication.getPackages()` edit should be necessary on a
 * modern RN project. Kept as a classic `ReactPackage` (rather than a `BaseReactPackage` /
 * Codegen-generated `TurboReactPackage`) for the same "works under both architectures via the
 * interop layer" reasoning as `BeaconUpdaterModule.kt`'s own header comment.
 */
class BeaconUpdaterPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(BeaconUpdaterModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
