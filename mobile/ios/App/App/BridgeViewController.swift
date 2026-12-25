import Capacitor
import GameController
import UIKit
import WebKit

/// The one screen of the app: the web view with the page in it.
final class BridgeViewController: CAPBridgeViewController {
    /// Called with the page's own background, now and whenever it changes.
    var onBackgroundChange: ((UIColor) -> Void)?

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        PageWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        // Until the page has painted, show its colour instead of white.
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(named: "Background")

        let watcher = PageBackgroundWatcher { [weak self] in self?.pageBackgroundChanged(to: $0) }
        webView?.configuration.userContentController.add(watcher, name: PageBackgroundWatcher.name)
        webView?.configuration.userContentController.addUserScript(PageBackgroundWatcher.script)
    }

    /// The page has its own light, dark and custom themes, so the clock's
    /// colour follows the page and not the phone's setting.
    private func pageBackgroundChanged(to color: UIColor) {
        var white: CGFloat = 1
        color.getWhite(&white, alpha: nil)
        bridge?.statusBarStyle = white < 0.5 ? .lightContent : .darkContent
        onBackgroundChange?(color)
    }
}

/// Reports the background colour of the screen the page shows. `underPageBackgroundColor` has it too,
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
              let last = "";
              let screen = null;
              const report = () => {
                if (screen !== root.firstElementChild) {
                  screen = root.firstElementChild;
                  if (screen) observer.observe(screen, { attributeFilter: ["class"] });
                }
                context.clearRect(0, 0, 1, 1);
                for (const element of [document.body, root.firstElementChild]) {
                  if (!element) continue;
                  context.fillStyle = getComputedStyle(element).backgroundColor;
                  context.fillRect(0, 0, 1, 1);
                }
                const rgba = [...context.getImageData(0, 0, 1, 1).data];
                if (rgba[3] !== 255 || String(rgba) === last) return;
                last = String(rgba);
                window.webkit.messageHandlers.\(name).postMessage(rgba);
              };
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

    init(onChange: @escaping (UIColor) -> Void) {
        self.onChange = onChange
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let rgba = message.body as? [Double], rgba.count == 4 else { return }
        onChange(UIColor(red: rgba[0] / 255, green: rgba[1] / 255, blue: rgba[2] / 255, alpha: 1))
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
