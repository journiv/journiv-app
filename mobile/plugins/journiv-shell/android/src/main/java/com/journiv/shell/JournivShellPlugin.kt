package com.journiv.shell

import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.Base64
import org.json.JSONArray

/** What only the shell knows about itself. */
@CapacitorPlugin(name = "JournivShell")
class JournivShellPlugin : Plugin() {
    override fun load() {
        bridge.webViewClient = PageClient(bridge)
        LaunchAction.onRequest = tellPage
        inbox.removeAbandoned()
    }

    private val inbox by lazy { ShareInbox(context) }

    /** Taken shares, until the page is done with their files. */
    private val taken by lazy { File(context.filesDir, "taken-shares") }

    /** Shares the page was told about. Each is announced once, so that someone
     *  who stays in the entry they are writing isn't asked again and again. */
    private var announced = emptySet<String>()

    private val tellPage = { notifyListeners("launchAction", JSObject()) }

    private var isRecording = false
    private var isOnScreen = true
    private val keepPageRunning = Runnable { setPageVisible(true) }

    override fun handleOnStart() {
        isOnScreen = true
        bridge.webView.removeCallbacks(keepPageRunning)
    }

    /**
     * The web view stops a page that has been hidden for some minutes, and then
     * nothing of a recording is kept any more until the app is opened again. So
     * it is told that the page can be seen, once the page has dealt with being
     * hidden (it pauses sound and keeps the draft).
     */
    override fun handleOnStop() {
        isOnScreen = false
        if (isRecording) bridge.webView.postDelayed(keepPageRunning, 1_000)
    }

    private fun setPageVisible(isVisible: Boolean) = bridge.webView
        .dispatchWindowVisibilityChanged(if (isVisible) View.VISIBLE else View.GONE)

    override fun handleOnDestroy() {
        bridge.webView.removeCallbacks(keepPageRunning)
        RecordingService.stop(context)
        // A new activity may have its own by now.
        if (LaunchAction.onRequest === tellPage) LaunchAction.onRequest = null
    }

    /** Answers each request once. The event only says there is one: it is lost
     *  when the page isn't running, so the page also asks when it starts. */
    @PluginMethod
    fun takeLaunchAction(call: PluginCall) = activity.runOnUiThread {
        // The last page may have gone before it took what it was told about.
        if (call.getBoolean("pageStarted") == true) {
            announced = emptySet()
            inbox.offerAgain(taken)
        }
        // Nothing opens, and above all nothing records, behind the lock.
        // Unlocking sends the event again.
        val request = if (appLock.state.isLocked) null else LaunchAction.take() ?: takeNewShares()
        call.resolve(JSObject().apply {
            if (request != null) {
                put("action", request.action.name)
                put("requestedAt", request.requestedAt)
            }
        })
    }

    /** Set by `distributionChannel` in android/app/build.gradle. */
    @PluginMethod
    fun getDistributionChannel(call: PluginCall) {
        val app = context.packageManager
            .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
        val channel = app.metaData?.getString("com.journiv.distributionChannel")
        if (channel.isNullOrEmpty()) call.reject("This build doesn't say where it came from")
        else call.resolve(JSObject().put("channel", channel))
    }

    @PluginMethod
    fun getAppLock(call: PluginCall) = activity.runOnUiThread { resolveAppLock(call) }

    /** Asks for the phone's owner first. The answer says how it is afterwards. */
    @PluginMethod
    fun setAppLock(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: return call.reject("Incomplete request")
        activity.runOnUiThread { appLock.setEnabled(enabled) { resolveAppLock(call) } }
    }

    private val appLock get() = (activity as AppLock.Host).appLock

    private fun resolveAppLock(call: PluginCall) = call.resolve(
        JSObject()
            .put("available", appLock.isAvailable)
            .put("enabled", appLock.state.isEnabled),
    )

    /** Called when the page starts and stops recording a voice note. */
    @PluginMethod
    fun setRecording(call: PluginCall) {
        val isRecording = call.getBoolean("recording") ?: return call.reject("Incomplete request")
        activity.runOnUiThread {
            this.isRecording = isRecording
            if (!isRecording && !isOnScreen) {
                bridge.webView.removeCallbacks(keepPageRunning)
                setPageVisible(false)
            }
        }
        try {
            if (isRecording) RecordingService.start(context) else RecordingService.stop(context)
            call.resolve()
        } catch (_: IllegalStateException) {
            call.reject("The app isn't on screen")
        }
    }

    private fun takeNewShares(): LaunchAction.Request? {
        val waiting = inbox.waiting().toSet()
        val isNew = (waiting - announced).isNotEmpty()
        announced = waiting
        return if (isNew) LaunchAction.Request(LaunchAction.share, System.currentTimeMillis()) else null
    }

    /** Hands over everything that was shared, once. The page calls
     *  `clearSharedContent` for each file it is done with. */
    @PluginMethod
    fun takeSharedContent(call: PluginCall) =
        call.resolve(JSObject().put("shares", JSONArray(inbox.take(taken).map { it.toJson() })))

    @PluginMethod
    fun clearSharedContent(call: PluginCall) {
        val paths = call.getArray("paths") ?: return call.reject("Incomplete request")
        inbox.remove(paths.toList<String>(), taken)
        call.resolve()
    }

    /** What was shared for an account that is no longer signed in. */
    @PluginMethod
    fun discardSharedContent(call: PluginCall) {
        inbox.removeAll()
        taken.deleteRecursively()
        call.resolve()
    }

    /** Changes parts of a file in place: Capacitor's own plugin can't. */
    @PluginMethod
    fun overwriteSavedFile(call: PluginCall) {
        try {
            val list = call.getArray("changes")
            val changes = (0 until list.length()).map {
                val change = list.getJSONObject(it)
                val at = change.getLong("at")
                if (change.has("data"))
                    SavedFiles.Change(at, Base64.getDecoder().decode(change.getString("data")))
                else SavedFiles.Change(at, change.getLong("length"))
            }
            SavedFiles(context.cacheDir).overwrite(call.getString("path")!!, changes)
            call.resolve()
        } catch (caught: Exception) {
            call.reject("The file couldn't be changed")
        }
    }
}

/** Answers the page's requests for media from a server without HTTPS. */
private class PageClient(private val bridge: Bridge) : BridgeWebViewClient(bridge) {
    private val relay = MediaRelay()

    /** The last page was recording if it went without a word. */
    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        RecordingService.stop(view.context)
    }

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse? {
        val prefix = bridge.localUrl.trimEnd('/') + MediaRelay.PATH
        val url = request.url.toString()
        if (!url.startsWith(prefix)) return super.shouldInterceptRequest(view, request)

        val range = request.requestHeaders.entries
            .firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value
        // Never as a page of its own, only within the app's.
        val answer = relay.get(if (request.isForMainFrame) "" else url.removePrefix(prefix), range)
        val reason = if (answer.status < 300) "OK" else "Not available"
        return WebResourceResponse(
            answer.type, null, answer.status, reason, answer.headers, answer.body,
        )
    }
}
