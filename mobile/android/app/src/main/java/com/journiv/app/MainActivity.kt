package com.journiv.app

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.graphics.ColorUtils
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.webkit.WebViewCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.android.R as CapacitorR

/** The one screen of the app: the web view with the page in it. */
class MainActivity : BridgeActivity() {
    /** Null until the page has painted. */
    private var pageIsLight: Boolean? = null

    /** Whether something is there to show instead of the launch screen. */
    private var hasFirstScreen = false

    override fun onCreate(savedInstanceState: Bundle?) {
        // Held until then, because the page's own splash has a smaller logo in
        // another place, and starts later.
        installSplashScreen().apply {
            setKeepOnScreenCondition { !hasFirstScreen }
            // Without Android's fade: it would only make people wait longer.
            setOnExitAnimationListener { it.remove() }
        }
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }

    /** Called when the web view is there, before the page is loaded into it. */
    override fun load() {
        val version = WebViewCompat.getCurrentWebViewPackage(this)?.versionName
            ?.substringBefore(".")?.toIntOrNull()
        if (version != null && version < OLDEST_WEB_VIEW) {
            setContentView(R.layout.old_web_view)
            hasFirstScreen = true
            return
        }
        val webView = findViewById<WebView>(CapacitorR.id.webview)
        val frame = webView.parent as View
        keepClearOfTheEdges(frame, pageHandlesBottom = (version ?: 0) >= WEB_VIEW_WITH_BOTTOM_EDGE)

        // Until the page has painted, show its colour instead of white.
        webView.setBackgroundColor(Color.TRANSPARENT)
        frame.setBackgroundColor(getColor(R.color.background))
        PageBackground.watch(webView, onFirstScreen = { hasFirstScreen = true }) { color ->
            frame.setBackgroundColor(color)
            pageIsLight = ColorUtils.calculateLuminance(color) > 0.5
            colourTheBars()
        }
        super.load()
    }

    /** Edge-to-edge gives the bars the phone's own light or dark again. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        window.decorView.post(::colourTheBars)
    }

    /** The page has its own light, dark and custom themes, so the clock's colour
     *  follows the page and not the phone's setting. */
    private fun colourTheBars() {
        val light = pageIsLight ?: return
        WindowCompat.getInsetsController(window, window.decorView).run {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }

    /**
     * Puts the page below the clock and beside the camera, as in a browser. The
     * page handles the bottom edge and the keyboard itself, where the web view
     * tells it about them.
     */
    private fun keepClearOfTheEdges(frame: View, pageHandlesBottom: Boolean) {
        ViewCompat.setOnApplyWindowInsetsListener(frame) { _, insets ->
            val edges = insets.getInsets(Type.systemBars() or Type.displayCutout())
            val keyboard = insets.getInsets(Type.ime()).bottom
            val bottom = if (pageHandlesBottom) 0 else maxOf(edges.bottom, keyboard)
            frame.setPadding(edges.left, edges.top, edges.right, bottom)

            // What is left for the page. Not CONSUMED: the web view would then
            // keep the last values it saw.
            val rest = if (pageHandlesBottom) maxOf(0, edges.bottom - keyboard) else 0
            WindowInsetsCompat.Builder(insets)
                .setInsets(Type.systemBars() or Type.displayCutout(), Insets.of(0, 0, 0, rest))
                .apply { if (!pageHandlesBottom) setInsets(Type.ime(), Insets.NONE) }
                .build()
        }
    }

    private companion object {
        /** The oldest one the page's styles work in. */
        const val OLDEST_WEB_VIEW = 111

        /** Older ones report a wrong bottom edge (crbug.com/40699457). */
        const val WEB_VIEW_WITH_BOTTOM_EDGE = 140
    }
}
