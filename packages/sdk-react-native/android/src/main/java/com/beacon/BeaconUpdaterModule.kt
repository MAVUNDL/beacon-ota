package com.beacon

/**
 * Native half of @beacon/sdk-react-native for Android.
 *
 * HONESTY NOTE (read this first): this file has since been built for real (`./gradlew
 * assembleDebug`/`assembleRelease`), linked into a real scaffolded RN app, and run live on a real
 * Android emulator — including a complete signed-bundle OTA update, a binary-diff update, and a
 * mandatory update with a real forced process restart (see the package README's "What's verified
 * vs. specified-but-unbuilt" section for the full narrative, including two real bugs that live
 * runs — not code review — caught and fixed). Any method not explicitly called out as verified
 * there should still be treated as "specified, reasoned-about, but not yet exercised live."
 *
 * Architecture note: implemented against the CLASSIC bridge (`ReactContextBaseJavaModule` +
 * `@ReactMethod`) rather than a Codegen-generated `NativeBeaconUpdaterSpec` base class. Under
 * React Native's interop layer this still satisfies `TurboModuleRegistry.getEnforcing` call sites
 * from JS on both old- and new-architecture apps without changes to this file — generating the
 * actual Codegen Java/C++ glue needs `react-native-codegen` to run inside a real app/library
 * build, which requires a real RN project this sandbox does not have.
 *
 * Brotli dependency: THIS FILE WILL NOT COMPILE until `org.brotli:dec` is uncommented in
 * `../build.gradle` (see that file's comment) — Android has no built-in Brotli support. Unlike
 * iOS, this one is a pure-JVM library with no NDK/native-toolchain step, so the import below is
 * written directly rather than behind an extra indirection seam.
 */

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.brotli.dec.BrotliInputStream
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

private const val MODULE_NAME = "BeaconUpdater"
private const val DOWNLOAD_PROGRESS_EVENT = "BeaconUpdater/downloadProgress"

/** Consecutive failed boots before an automatic revert — keep in sync with
 *  ../../../../../src/constants.ts#BOOT_FAILURE_THRESHOLD. */
private const val BOOT_FAILURE_THRESHOLD = 2

private const val MAGIC = "BDF1"
private const val HEADER_SIZE = 16
private const val OP_COPY: Int = 0
private const val OP_INSERT: Int = 1

class BeaconUpdaterModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    private val executor = Executors.newCachedThreadPool()
    private val prefs: SharedPreferences by lazy {
        reactApplicationContext.getSharedPreferences("beacon_updater_metadata", Context.MODE_PRIVATE)
    }

    override fun getName(): String = MODULE_NAME

    // -----------------------------------------------------------------------------------------
    // Paths
    //
    // TODO(project-specific — required before this module actually works): where the "active
    // bundle" lives depends on how the host app boots its JS bundle. The stock RN template loads
    // `index.android.bundle` from the read-only APK assets, which can never be overwritten at
    // runtime. Enabling OTA updates means `MainApplication`/the `ReactNativeHost` must instead
    // override `getJSBundleFile()` to point at a *writable* path (internal storage) that defaults
    // to the assets-baked bundle until an update has been applied — the same requirement
    // CodePush and Expo Updates each place on their host apps. That change lives in the host
    // app's `MainApplication.kt`, not in this SDK package.
    // -----------------------------------------------------------------------------------------
    private fun supportDir(): File {
        val dir = File(reactApplicationContext.filesDir, "BeaconUpdater")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun activeBundleFile() = File(supportDir(), "bundle-current.js")
    private fun lastGoodBundleFile() = File(supportDir(), "bundle-last-good.js")
    private fun stagingFile(suffix: String) = File(supportDir(), "staged-${UUID.randomUUID()}-$suffix.js")

    // -----------------------------------------------------------------------------------------
    // Restart — used by installMode "immediate" (right away) and "on_next_resume" (deferred via a
    // one-shot Activity lifecycle callback below).
    //
    // Deliberately a full PROCESS restart (relaunch the launcher Activity, then kill this
    // process), the same technique `react-native-restart` uses — NOT `ReactHost.reload()` /
    // `ReactInstanceManager.recreateReactContextInBackground()`. Those only re-run the *existing*
    // JS instance against whatever `JSBundleLoader` was baked in when the host's `ReactHost`/
    // `ReactInstanceManager` was first constructed (see `DefaultReactHost.getDefaultReactHost` —
    // it even caches that instance in a process-lifetime singleton). On a device's very first OTA
    // update, that loader was built pointing at the bundle baked into the APK's assets, because no
    // `bundle-current.js` existed yet at construction time — a `reload()` there would silently
    // reload the SAME OLD bundle instead of the one just committed above, since the loader itself
    // doesn't change without re-evaluating the host app's `getJSBundleFile()`/`jsBundleFilePath`
    // logic from scratch. A real process restart is the only mechanism that's correct on both the
    // first-ever update and every subsequent one, and it also works for host apps still on the
    // classic bridge (`ReactInstanceManager`/`ReactNativeHost`), which have no `reactHost` at all.
    // -----------------------------------------------------------------------------------------
    private fun restartProcess() {
        UiThreadUtil.runOnUiThread {
            val context = reactApplicationContext.applicationContext
            val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                context.startActivity(launchIntent)
            }
            Runtime.getRuntime().exit(0)
        }
    }

    private fun restartProcessOnNextResume() {
        val app = reactApplicationContext.applicationContext as? Application ?: return
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) {
                app.unregisterActivityLifecycleCallbacks(this)
                restartProcess()
            }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }

    // -----------------------------------------------------------------------------------------
    // Metadata (SharedPreferences — small scalar fields, no need for a JSON file on this platform)
    // -----------------------------------------------------------------------------------------
    private fun currentBundleLabel(): Int = prefs.getInt("currentBundleLabel", 0)
    private fun pendingVerificationLabel(): Int? = if (prefs.contains("pendingVerificationLabel")) prefs.getInt("pendingVerificationLabel", 0) else null
    private fun pendingVerificationReleaseId(): String? = prefs.getString("pendingVerificationReleaseId", null)
    private fun previousGoodBundleLabel(): Int = prefs.getInt("previousGoodBundleLabel", 0)
    private fun bootAttempt(): Int = prefs.getInt("bootAttempt", 0)

    private fun pendingCrashReleaseId(): String? = prefs.getString("pendingCrashReleaseId", null)
    private fun pendingCrashLabel(): Int? = if (prefs.contains("pendingCrashLabel")) prefs.getInt("pendingCrashLabel", 0) else null
    private fun pendingCrashOccurredAt(): Double? = if (prefs.contains("pendingCrashOccurredAt")) prefs.getFloat("pendingCrashOccurredAt", 0f).toDouble() else null

    // -----------------------------------------------------------------------------------------
    // Boot-time crash-aware rollback
    //
    // TODO(project-specific — required for the rollback to take effect in time): call
    // `BeaconUpdaterModule.performBootCheck(context)` from `MainApplication.onCreate()`, BEFORE
    // `ReactNativeHost.getJSBundleFile()` is ever consulted — a `ReactContextBaseJavaModule`'s own
    // constructor runs lazily on first JS-side access, which is too late to swap the bundle file
    // out from under this launch. Exposed as a companion-object function for exactly that reason.
    // -----------------------------------------------------------------------------------------
    companion object {
        @JvmStatic
        fun performBootCheck(context: Context) {
            val prefs = context.getSharedPreferences("beacon_updater_metadata", Context.MODE_PRIVATE)
            if (!prefs.contains("pendingVerificationLabel")) return // nothing awaiting verification
            val pendingLabel = prefs.getInt("pendingVerificationLabel", 0)

            val nextAttempt = prefs.getInt("bootAttempt", 0) + 1
            if (nextAttempt < BOOT_FAILURE_THRESHOLD) {
                prefs.edit().putInt("bootAttempt", nextAttempt).apply()
                return
            }

            val supportDir = File(context.filesDir, "BeaconUpdater")
            val active = File(supportDir, "bundle-current.js")
            val lastGood = File(supportDir, "bundle-last-good.js")
            if (lastGood.exists()) {
                active.delete()
                lastGood.copyTo(active, overwrite = true)
            }

            val releaseId = prefs.getString("pendingVerificationReleaseId", null)
            prefs.edit()
                .putString("pendingCrashReleaseId", releaseId)
                .putInt("pendingCrashLabel", pendingLabel)
                .putFloat("pendingCrashOccurredAt", (System.currentTimeMillis()).toFloat())
                .putInt("currentBundleLabel", prefs.getInt("previousGoodBundleLabel", 0))
                .remove("pendingVerificationLabel")
                .remove("pendingVerificationReleaseId")
                .putInt("bootAttempt", 0)
                .apply()
        }
    }

    // -----------------------------------------------------------------------------------------
    // Spec: getConstants — `ReactContextBaseJavaModule#getConstants()` is the classic-bridge
    // counterpart of the JS Spec's reserved `getConstants()` method name (same role as iOS's
    // `constantsToExport()`); it is NOT exported via `@ReactMethod`.
    // -----------------------------------------------------------------------------------------
    override fun getConstants(): MutableMap<String, Any?> {
        val appVersion = try {
            reactApplicationContext.packageManager
                .getPackageInfo(reactApplicationContext.packageName, 0)
                .versionName ?: "0.0.0"
        } catch (e: Exception) {
            "0.0.0"
        }
        return mutableMapOf(
            "currentBundleLabel" to currentBundleLabel(),
            "appVersion" to appVersion,
            "pendingBundlePath" to if (pendingVerificationLabel() != null) activeBundleFile().absolutePath else null,
        )
    }

    // -----------------------------------------------------------------------------------------
    // Spec: getCurrentBundleLabel — a real `@ReactMethod`, deliberately NOT read from the
    // `getConstants()` map above. RN's bridge evaluates `getConstants()` exactly once, at module
    // init, and caches it in JS for the life of the instance — correct for genuinely-constant
    // values, wrong for `currentBundleLabel`, which `commitStagedBundle` mutates mid-session for
    // `"on_next_restart"`/`"on_next_resume"`. See that method's spec doc for the real bug this
    // fixed (a live-tested infinite re-download/re-apply loop).
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun getCurrentBundleLabel(promise: Promise) {
        promise.resolve(currentBundleLabel())
    }

    // -----------------------------------------------------------------------------------------
    // Spec: getOrCreateDeviceId
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun getOrCreateDeviceId(promise: Promise) {
        val existing = prefs.getString("deviceId", null)
        if (existing != null) {
            promise.resolve(existing)
            return
        }
        val newId = UUID.randomUUID().toString()
        prefs.edit().putString("deviceId", newId).apply()
        promise.resolve(newId)
    }

    // -----------------------------------------------------------------------------------------
    // Spec: downloadFile — streamed via HttpURLConnection on a background executor (no OkHttp/
    // extra dependency assumed; a real project may prefer swapping this for OkHttp, which RN's
    // own networking stack already bundles transitively).
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun downloadFile(url: String, requestId: String, promise: Promise) {
        executor.execute {
            var connection: HttpURLConnection? = null
            try {
                val dest = stagingFile("download")
                connection = URL(url).openConnection() as HttpURLConnection
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                connection.connect()

                if (connection.responseCode !in 200..299) {
                    throw IOException("HTTP ${connection.responseCode} downloading $url")
                }

                val contentLength = connection.contentLengthLong
                var bytesWritten = 0L
                connection.inputStream.use { input ->
                    dest.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            bytesWritten += read
                            emitProgress(requestId, bytesWritten, contentLength)
                        }
                    }
                }

                val result = Arguments.createMap()
                result.putString("path", dest.absolutePath)
                result.putDouble("size", bytesWritten.toDouble())
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("BEACON_DOWNLOAD_FAILED", e.message, e)
            } finally {
                connection?.disconnect()
            }
        }
    }

    private fun emitProgress(requestId: String, bytesWritten: Long, contentLength: Long) {
        val body: WritableMap = Arguments.createMap()
        body.putString("requestId", requestId)
        body.putDouble("bytesWritten", bytesWritten.toDouble())
        body.putDouble("contentLength", contentLength.toDouble())
        reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(DOWNLOAD_PROGRESS_EVENT, body)
    }

    // -----------------------------------------------------------------------------------------
    // Spec: applyDiffPatch / applyFullBundle
    //
    // The COPY/INSERT replay loop below is real, working logic that mirrors
    // packages/core/src/delta.ts#applyBundlePatch byte-for-byte. Only the brotli-decompress call
    // (`BrotliInputStream`) depends on the not-yet-added Gradle dependency noted at the top of
    // this file.
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun applyDiffPatch(patchFilePath: String, promise: Promise) {
        executor.execute {
            try {
                val patchBytes = File(patchFilePath).readBytes()
                val oldBuf = activeBundleFile().readBytes()
                val raw = decompressBrotli(patchBytes)
                val newBundle = applyBeaconDeltaOps(raw, oldBuf)

                val staged = stagingFile("staged-diff")
                staged.writeBytes(newBundle)

                val result = Arguments.createMap()
                result.putString("stagedPath", staged.absolutePath)
                result.putDouble("size", newBundle.size.toDouble())
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("BEACON_PATCH_APPLY_FAILED", e.message, e)
            }
        }
    }

    @ReactMethod
    fun applyFullBundle(bundleFilePath: String, promise: Promise) {
        executor.execute {
            try {
                val data = File(bundleFilePath).readBytes()
                val staged = stagingFile("staged-full")
                staged.writeBytes(data)

                val result = Arguments.createMap()
                result.putString("stagedPath", staged.absolutePath)
                result.putDouble("size", data.size.toDouble())
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("BEACON_STAGE_FAILED", e.message, e)
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Spec: readStagedBundle / commitStagedBundle / discardStagedBundle
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun readStagedBundle(stagedPath: String, promise: Promise) {
        executor.execute {
            try {
                val bytes = File(stagedPath).readBytes()
                promise.resolve(android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
            } catch (e: Exception) {
                promise.reject("BEACON_READ_FAILED", e.message, e)
            }
        }
    }

    @ReactMethod
    fun commitStagedBundle(stagedPath: String, releaseId: String, label: Double, installMode: String, promise: Promise) {
        try {
            val active = activeBundleFile()
            val lastGood = lastGoodBundleFile()

            if (active.exists()) {
                lastGood.delete()
                active.copyTo(lastGood, overwrite = true)
            }

            val staged = File(stagedPath)
            active.delete()
            if (!staged.renameTo(active)) {
                // renameTo can fail across filesystems/volumes — fall back to copy+delete.
                staged.copyTo(active, overwrite = true)
                staged.delete()
            }

            // NOTE: .commit() (synchronous), deliberately NOT .apply() (async) — this exact write
            // was the root cause of a real bug found while testing "immediate" mode live: .apply()
            // queues the disk write and returns immediately, and `restartProcess()` below can call
            // `Runtime.getRuntime().exit(0)` before that queued write ever reaches disk (it bypasses
            // the normal Activity-lifecycle hooks Android relies on to flush pending `apply()`
            // writes — see `QueuedWork` — so nothing else forces the flush first). The observed
            // symptom was a genuine infinite loop: `currentBundleLabel` silently reverted to its
            // pre-update value after every restart, so the device never stopped reporting itself as
            // out of date, re-downloaded and re-"applied" the same mandatory release, and restarted
            // again — confirmed via `adb logcat` showing a new process start every ~8-9 seconds. This
            // method already runs off the JS/UI threads (no `executor.execute` wrapper needed for
            // that reason), so the small synchronous-disk-write cost here is safe to pay.
            val committed = prefs.edit()
                .putString("previousGoodBundlePath", lastGood.absolutePath)
                .putInt("previousGoodBundleLabel", currentBundleLabel())
                .putInt("currentBundleLabel", label.toInt())
                .putInt("pendingVerificationLabel", label.toInt())
                .putString("pendingVerificationReleaseId", releaseId)
                .putInt("bootAttempt", 0)
                .commit()
            if (!committed) {
                promise.reject("BEACON_COMMIT_FAILED", "SharedPreferences commit() returned false")
                return
            }

            when (installMode) {
                "immediate" -> {
                    promise.resolve(null)
                    restartProcess()
                }
                "on_next_restart" -> promise.resolve(null)
                "on_next_resume" -> {
                    promise.resolve(null)
                    restartProcessOnNextResume()
                }
                else -> promise.resolve(null)
            }
        } catch (e: Exception) {
            promise.reject("BEACON_COMMIT_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun discardStagedBundle(stagedPath: String, promise: Promise) {
        File(stagedPath).delete()
        promise.resolve(null)
    }

    // -----------------------------------------------------------------------------------------
    // Spec: restartApp — a standalone, callable-anytime version of the same restart
    // `commitStagedBundle`'s `"immediate"` branch triggers automatically. Added so a host app that
    // staged an update with `"on_next_restart"`/`"on_next_resume"` (deliberately NOT restarting
    // right away) can still let the user decide *when* to actually restart — e.g. a custom "Update
    // ready — Restart now" banner whose button just calls this, with no re-download or
    // re-verification needed since the bundle file was already swapped in at commit time. Safe to
    // call even when nothing is staged: it's just a restart, and a restart with no pending update
    // simply reloads whatever is currently active (a harmless no-op from the user's perspective).
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun restartApp(promise: Promise) {
        promise.resolve(null)
        restartProcess()
    }

    // -----------------------------------------------------------------------------------------
    // Spec: markBootSuccessful / revertToLastGoodBundle
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun markBootSuccessful(promise: Promise) {
        prefs.edit()
            .remove("pendingVerificationLabel")
            .remove("pendingVerificationReleaseId")
            .putInt("bootAttempt", 0)
            .apply()
        promise.resolve(null)
    }

    @ReactMethod
    fun revertToLastGoodBundle(promise: Promise) {
        try {
            val lastGoodPath = prefs.getString("previousGoodBundlePath", null)
            val lastGood = lastGoodPath?.let { File(it) }
            if (lastGood == null || !lastGood.exists()) {
                promise.reject("BEACON_NO_ROLLBACK_TARGET", "No last-known-good bundle recorded")
                return
            }
            val active = activeBundleFile()
            active.delete()
            lastGood.copyTo(active, overwrite = true)
            prefs.edit()
                .putInt("currentBundleLabel", previousGoodBundleLabel())
                .remove("pendingVerificationLabel")
                .remove("pendingVerificationReleaseId")
                .putInt("bootAttempt", 0)
                .apply()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("BEACON_REVERT_FAILED", e.message, e)
        }
    }

    // -----------------------------------------------------------------------------------------
    // Spec: pending crash report queue
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun getPendingCrashReport(promise: Promise) {
        val releaseId = pendingCrashReleaseId()
        val label = pendingCrashLabel()
        val occurredAt = pendingCrashOccurredAt()
        if (releaseId == null || label == null || occurredAt == null) {
            promise.resolve(null)
            return
        }
        val result = Arguments.createMap()
        result.putString("releaseId", releaseId)
        result.putInt("label", label)
        result.putDouble("occurredAt", occurredAt)
        promise.resolve(result)
    }

    @ReactMethod
    fun clearPendingCrashReport(promise: Promise) {
        prefs.edit()
            .remove("pendingCrashReleaseId")
            .remove("pendingCrashLabel")
            .remove("pendingCrashOccurredAt")
            .apply()
        promise.resolve(null)
    }

    // -----------------------------------------------------------------------------------------
    // NativeEventEmitter plumbing (required by the TurboModule Spec; RN's `RCTDeviceEventEmitter`
    // handles subscription bookkeeping for us — these are intentionally no-ops).
    // -----------------------------------------------------------------------------------------
    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Double) {}
}

// ---------------------------------------------------------------------------------------------
// Beacon Delta Format v1 (must mirror packages/core/src/delta.ts EXACTLY)
// ---------------------------------------------------------------------------------------------

private fun decompressBrotli(input: ByteArray): ByteArray {
    BrotliInputStream(input.inputStream()).use { stream ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = stream.read(buffer)
            if (read == -1) break
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }
}

private fun readUInt32LE(buf: ByteArray, offset: Int): Long {
    return (buf[offset].toLong() and 0xff) or
        ((buf[offset + 1].toLong() and 0xff) shl 8) or
        ((buf[offset + 2].toLong() and 0xff) shl 16) or
        ((buf[offset + 3].toLong() and 0xff) shl 24)
}

/** Replays the exact COPY/INSERT op stream `createBundleDiff` writes. Real, working logic — not
 *  a stub — for everything after brotli-decompression. */
private fun applyBeaconDeltaOps(raw: ByteArray, oldBuf: ByteArray): ByteArray {
    val magicBytes = MAGIC.toByteArray(Charsets.US_ASCII)
    require(raw.size >= HEADER_SIZE && raw.copyOfRange(0, 4).contentEquals(magicBytes)) {
        "Beacon delta patch: bad magic header — patch is corrupt or wrong format"
    }

    val oldSize = readUInt32LE(raw, 4)
    val newSize = readUInt32LE(raw, 8).toInt()
    val opCount = readUInt32LE(raw, 12)

    require(oldSize == oldBuf.size.toLong()) {
        "Beacon delta patch: old bundle size mismatch (patch expects $oldSize bytes, got ${oldBuf.size}) — " +
            "patch was likely built from a different base release"
    }

    val out = ByteArray(newSize)
    var outPos = 0
    var readPos = HEADER_SIZE

    for (i in 0 until opCount) {
        val opType = raw[readPos].toInt() and 0xff
        readPos += 1
        when (opType) {
            OP_COPY -> {
                val oldOffset = readUInt32LE(raw, readPos).toInt()
                readPos += 4
                val length = readUInt32LE(raw, readPos).toInt()
                readPos += 4
                System.arraycopy(oldBuf, oldOffset, out, outPos, length)
                outPos += length
            }
            OP_INSERT -> {
                val length = readUInt32LE(raw, readPos).toInt()
                readPos += 4
                System.arraycopy(raw, readPos, out, outPos, length)
                readPos += length
                outPos += length
            }
            else -> throw IOException("Beacon delta patch: unknown op type $opType at byte ${readPos - 1}")
        }
    }

    require(outPos == newSize) {
        "Beacon delta patch: reconstructed size $outPos does not match expected $newSize"
    }
    return out
}
