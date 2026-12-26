package com.journiv.app

import android.annotation.SuppressLint
import android.graphics.Color
import android.webkit.WebView
import androidx.webkit.WebViewCompat

/** Reports the background colour of the screen the page shows, and when the first
 *  one has replaced the splash in index.html. */
object PageBackground {
    private const val NAME = "journivBackground"
    private const val READY = "ready"
    private val PAGE = setOf("https://localhost")

    /**
     * A theme is a class on <html> or a stylesheet in <head>; the sign-in pages
     * and the journal replace each other in #root, and the journal's class says
     * whether a list or an entry fills the screen. The canvas turns any CSS
     * colour into plain red, green and blue. The same script is in the iPhone
     * app's BridgeViewController.swift.
     */
    private const val SCRIPT = """
        addEventListener("DOMContentLoaded", () => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          const root = document.getElementById("root");
          let last = "";
          let screen = null;
          let covered = true;
          const report = () => {
            const first = root.firstElementChild;
            if (covered && first && first.id !== "splash") {
              covered = false;
              // The second frame starts when the first has been painted.
              requestAnimationFrame(() => requestAnimationFrame(() => $NAME.postMessage("$READY")));
            }
            if (screen !== root.firstElementChild) {
              screen = root.firstElementChild;
              if (screen) observer.observe(screen, { attributeFilter: ["class"] });
            }
            // Empty for a moment between two screens: neither has body's colour.
            if (!screen) return;
            context.clearRect(0, 0, 1, 1);
            for (const element of [document.body, screen]) {
              context.fillStyle = getComputedStyle(element).backgroundColor;
              context.fillRect(0, 0, 1, 1);
            }
            const rgba = [...context.getImageData(0, 0, 1, 1).data];
            if (rgba[3] !== 255 || String(rgba) === last) return;
            last = String(rgba);
            $NAME.postMessage(last);
          };
          const observer = new MutationObserver(report);
          observer.observe(document.documentElement, { attributes: true });
          observer.observe(document.head, { childList: true, subtree: true });
          observer.observe(root, { childList: true });
          addEventListener("load", report);
          report();
        });
    """

    /** Call before the page is loaded. Every web view the app accepts can do this. */
    @SuppressLint("RequiresFeature")
    fun watch(webView: WebView, onFirstScreen: () -> Unit, onChange: (Int) -> Unit) {
        WebViewCompat.addWebMessageListener(webView, NAME, PAGE) { _, message, _, isMainFrame, _ ->
            if (isMainFrame && message.data == READY) onFirstScreen()
            val rgba = message.data.orEmpty().split(",").mapNotNull { it.toIntOrNull() }
            if (isMainFrame && rgba.size == 4) onChange(Color.rgb(rgba[0], rgba[1], rgba[2]))
        }
        WebViewCompat.addDocumentStartJavaScript(webView, SCRIPT, PAGE)
    }
}
