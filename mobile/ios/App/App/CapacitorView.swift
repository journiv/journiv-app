import SwiftUI
import Capacitor

/// The page, clear of the status bar and, in landscape, of the notch. It is
/// laid out for those being outside of it, as in a browser; the strips beside
/// it get the page's background.
struct AppScreen: View {
    @State private var background = Color("Background")
    @State private var isLaunching = true

    var body: some View {
        // Without a fade: it would only make people wait longer.
        CapacitorView(background: $background, onFirstScreen: { isLaunching = false })
            // The page handles the bottom edge, and the keyboard, itself.
            .ignoresSafeArea(.all, edges: .bottom)
            .background(background.ignoresSafeArea())
            .overlay {
                if isLaunching { LaunchCover() }
            }
    }
}

/// The same picture as LaunchScreen.storyboard, in the same place. It takes over
/// from it without a visible change, and stays until the page's first screen is
/// there. The page's own splash can't: it starts later, and its middle is lower,
/// because the page begins below the clock. The app lock covers the page with it too.
struct LaunchCover: View {
    var body: some View {
        Color("Background")
            .overlay {
                Image("LaunchMark").resizable().frame(width: 56, height: 56)
            }
            .ignoresSafeArea()
            .accessibilityElement()
            .accessibilityLabel("Journiv")
    }
}

struct CapacitorView: UIViewControllerRepresentable {
    @Binding var background: Color
    let onFirstScreen: () -> Void

    func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = BridgeViewController()
        controller.onBackgroundChange = { color in
            // Not while SwiftUI is still making this view.
            DispatchQueue.main.async { background = Color(color) }
        }
        controller.onFirstScreen = { DispatchQueue.main.async(execute: onFirstScreen) }
        return controller
    }

    func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
