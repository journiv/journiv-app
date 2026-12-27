import Capacitor
import GameController
import UIKit
import WebKit

/// The one screen of the app: the web view with the page in it.
final class BridgeViewController: CAPBridgeViewController {
    /// Called with the page's own background, now and whenever it changes.
    var onBackgroundChange: ((UIColor) -> Void)?
    /// Called once, when the page shows its first screen instead of its splash.
    var onFirstScreen: (() -> Void)?

    /// The page's colour while the launch screen still covers it.
    private var backgroundBehindLaunch: UIColor?
    private var isCovered = true

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        PageWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        // Until the page has painted, show its colour instead of white.
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(named: "Background")

        let watcher = PageBackgroundWatcher(
            onChange: { [weak self] in self?.pageBackgroundChanged(to: $0) },
            onFirstScreen: { [weak self] in self?.firstScreenShown() }
        )
        webView?.configuration.userContentController.add(watcher, name: PageBackgroundWatcher.name)
        webView?.configuration.userContentController.addUserScript(PageBackgroundWatcher.script)

        let backSwipe = BackSwipeSwitch { [weak self] allowed in
            self?.webView?.allowsBackForwardNavigationGestures = allowed
        }
        webView?.configuration.userContentController.add(backSwipe, name: BackSwipeSwitch.name)
    }

    /// The page has its own light, dark and custom themes, so the clock's
    /// colour follows the page and not the phone's setting.
    private func pageBackgroundChanged(to color: UIColor) {
        onBackgroundChange?(color)
        guard !isCovered else {
            backgroundBehindLaunch = color
            return
        }
        var white: CGFloat = 1
        color.getWhite(&white, alpha: nil)
        bridge?.statusBarStyle = white < 0.5 ? .lightContent : .darkContent
    }

    private func firstScreenShown() {
        guard isCovered else { return }
        isCovered = false
        if let backgroundBehindLaunch { pageBackgroundChanged(to: backgroundBehindLaunch) }
        onFirstScreen?()
    }
}

/// Reports the background colour of the screen the page shows, and when the first
/// one has replaced the splash in index.html. `underPageBackgroundColor` has it too,
/// but doesn't report a change of theme.
private final class PageBackgroundWatcher: NSObject, WKScriptMessageHandler {
    static let name = "journivBackground"

    /// A theme is a class on <html> or a stylesheet in <head>; the sign-in pages
    /// and the journal replace each other in #root, and the journal's class says
    /// whether a list or an entry fills the screen. The canvas turns any CSS
    /// colour into plain red, green and blue.
    static let script = WKUserScript(
        source: """
            (() => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d", { willReadFrequently: true });
              const root = document.getElementById("root");
              // What dims the page behind a sheet, dialog, menu or photo.
              const LAYER = '[data-slot$="-overlay"], .yarl__container';
              let last = "";
              let screen = null;
              const send = (message) => window.webkit.messageHandlers.\(name).postMessage(message);
              let covered = true;
              const report = () => {
                const first = root.firstElementChild;
                if (covered && first && first.id !== "splash") {
                  covered = false;
                  // The second frame starts when the first has been painted.
                  requestAnimationFrame(() => requestAnimationFrame(() => send("ready")));
                }
                if (screen !== root.firstElementChild) {
                  screen = root.firstElementChild;
                  if (screen) observer.observe(screen, { attributeFilter: ["class"] });
                }
                // Empty for a moment between two screens: neither has body's colour.
                if (!screen) return;
                context.clearRect(0, 0, 1, 1);
                for (const element of [document.body, screen, ...document.querySelectorAll(LAYER)]) {
                  const style = getComputedStyle(element);
                  context.globalAlpha = 1;
                  for (let e = element; e && e !== document.body; e = e.parentElement) {
                    context.globalAlpha *= getComputedStyle(e).opacity;
                  }
                  context.fillStyle = style.backgroundColor;
                  context.fillRect(0, 0, 1, 1);
                }
                const rgba = [...context.getImageData(0, 0, 1, 1).data];
                if (rgba[3] !== 255 || String(rgba) === last) return;
                last = String(rgba);
                send(rgba);
              };
              // A layer over the page fades, and follows a sheet that is dragged away.
              // Looks at every frame until it has kept its colour for a while.
              let still = -1;
              const follow = () => {
                const before = last;
                report();
                still = last === before ? still + 1 : 0;
                if (still < 30) requestAnimationFrame(follow);
                else still = -1;
              };
              const layerMayChange = () => {
                if (still < 0) requestAnimationFrame(follow);
                still = 0;
              };
              new MutationObserver(layerMayChange).observe(document.body, { childList: true });
              for (const type of ["transitionrun", "animationstart", "touchmove"]) {
                addEventListener(type, () => document.querySelector(LAYER) && layerMayChange(), { passive: true });
              }
              const observer = new MutationObserver(report);
              observer.observe(document.documentElement, { attributes: true });
              observer.observe(document.head, { childList: true, subtree: true });
              observer.observe(root, { childList: true });
              addEventListener("load", report);
              report();
            })();
            """,
        injectionTime: .atDocumentEnd,
        forMainFrameOnly: true
    )

    private let onChange: (UIColor) -> Void
    private let onFirstScreen: () -> Void

    init(onChange: @escaping (UIColor) -> Void, onFirstScreen: @escaping () -> Void) {
        self.onChange = onChange
        self.onFirstScreen = onFirstScreen
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.body as? String == "ready" { return onFirstScreen() }
        guard let rgba = message.body as? [Double], rgba.count == 4 else { return }
        onChange(UIColor(red: rgba[0] / 255, green: rgba[1] / 255, blue: rgba[2] / 255, alpha: 1))
    }
}

/// The web view can go back with a swipe by itself, but would do so everywhere.
/// The page says when it may (backSwipe.ts in the frontend).
private final class BackSwipeSwitch: NSObject, WKScriptMessageHandler {
    static let name = "journivBackSwipe"

    private let onChange: (Bool) -> Void

    init(onChange: @escaping (Bool) -> Void) {
        self.onChange = onChange
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let allowed = message.body as? Bool else { return }
        onChange(allowed)
    }
}

private final class PageWebView: WKWebView {
    /// The bar with arrows and a tick that iOS puts above the keyboard. With a
    /// hardware keyboard it floats at the bottom of the screen instead, on top
    /// of the editor's formatting bar, and has nothing to close.
    override var inputAccessoryView: UIView? {
        GCKeyboard.coalesced == nil ? super.inputAccessoryView : nil
    }
}
