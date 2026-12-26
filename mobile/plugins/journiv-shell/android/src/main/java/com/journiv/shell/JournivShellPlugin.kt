package com.journiv.shell

import android.content.pm.PackageManager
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

/** What only the shell knows about itself. */
@CapacitorPlugin(name = "JournivShell")
class JournivShellPlugin : Plugin() {
    override fun load() {
        bridge.webViewClient = PageClient(bridge)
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
}

/** Answers the page's requests for media from a server without HTTPS. */
private class PageClient(private val bridge: Bridge) : BridgeWebViewClient(bridge) {
    private val relay = MediaRelay()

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
