import SwiftUI
import Capacitor

/// The page, clear of the status bar and, in landscape, of the notch. It is
/// laid out for those being outside of it, as in a browser; the strips beside
/// it get the page's background.
struct AppScreen: View {
    @State private var background = Color("Background")

    var body: some View {
        CapacitorView(background: $background)
            // The page handles the bottom edge, and the keyboard, itself.
            .ignoresSafeArea(.all, edges: .bottom)
            .background(background.ignoresSafeArea())
    }
}

struct CapacitorView: UIViewControllerRepresentable {
    @Binding var background: Color

    func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let controller = BridgeViewController()
        controller.onBackgroundChange = { color in
            // Not while SwiftUI is still making this view.
            DispatchQueue.main.async { background = Color(color) }
        }
        return controller
    }

    func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
