package com.journiv.app

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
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
import com.journiv.shell.AppLock

/** The one screen of the app: the web view with the page in it. */
class MainActivity : BridgeActivity(), AppLock.Host {
    override lateinit var appLock: AppLock
        private set

    /** Over the page while the app is locked. */
    private var cover: View? = null

    /** The back button must not reach the page behind it. */
    private val leaveWhileLocked = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            moveTaskToBack(true)
        }
    }

    /** Null until the page has painted. */
    private var pageIsLight: Boolean? = null

    /** Whether something is there to show instead of the launch screen. */
    private var hasFirstScreen = false

    override fun onCreate(savedInstanceState: Bundle?) {
        appLock = AppLock(this, ::showLock)
        // Held until then, because the page's own splash has a smaller logo in
        // another place, and starts later.
        installSplashScreen().apply {
            setKeepOnScreenCondition { !hasFirstScreen && !appLock.state.isLocked }
            // Without Android's fade: it would only make people wait longer.
            setOnExitAnimationListener { it.remove() }
        }
        enableEdgeToEdge()
        // Android starts it again with the tap on the reminder that started it
        // before, and that one has been dealt with.
        if (savedInstanceState != null) intent.removeExtra("LocalNotificationId")
        super.onCreate(savedInstanceState)
        // After the page's own, so this one comes first.
        onBackPressedDispatcher.addCallback(this, leaveWhileLocked)
        showLock()
    }

    override fun onStart() {
        super.onStart()
        appLock.state.returned()
        showLock()
    }

    override fun onResume() {
        super.onResume()
        if (appLock.state.appeared()) appLock.unlock()
    }

    override fun onStop() {
        super.onStop()
        appLock.state.left()
        showLock()
    }

    @Deprecated("Everything newer still goes through this")
    override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
        appLock.state.startedPicking()
        super.startActivityForResult(intent, requestCode, options)
    }

    private fun showLock() {
        val state = appLock.state
        // Nothing of the journal among the recent apps. Before Android 13 that
        // also stops screenshots.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!state.isEnabled)
        else window.setFlags(if (state.isEnabled) FLAG_SECURE else 0, FLAG_SECURE)

        if (state.isLocked == (cover != null)) return
        leaveWhileLocked.isEnabled = state.isLocked
        val content = findViewById<ViewGroup>(android.R.id.content)
        val page = content.getChildAt(0)
        (page as? ViewGroup)?.descendantFocusability =
            if (state.isLocked) ViewGroup.FOCUS_BLOCK_DESCENDANTS
            else ViewGroup.FOCUS_BEFORE_DESCENDANTS
        if (state.isLocked) {
            // Neither the keyboard nor a screen reader reaches what is behind.
            WindowCompat.getInsetsController(window, page).hide(Type.ime())
            page.clearFocus()
            page.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            cover = layoutInflater.inflate(R.layout.lock, content, false).also {
                it.findViewById<View>(R.id.unlock).setOnClickListener { appLock.unlock() }
                content.addView(it)
            }
        } else {
            content.removeView(cover)
            cover = null
            page.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        }
        colourTheBars()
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
        val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val light = if (cover != null) night != Configuration.UI_MODE_NIGHT_YES
        else pageIsLight ?: return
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
