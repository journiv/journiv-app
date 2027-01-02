import JournivLaunch
import JournivShellPlugin
import SwiftUI
import UIKit

// SwiftUI owns the app's window, and a scene delegate that implements
// scene(_:openURLContexts:) would take URL delivery away from App.swift's .onOpenURL.
// This one covers the journal while it is locked or in the app switcher, and takes the
// tap on a notification that started the app.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private let lock = AppLock.shared
    /// A window of its own, because share sheets, photo pickers and sign-in
    /// are above anything inside the app's.
    private var cover: UIWindow?
    private weak var covered: UIWindow?
    private weak var scene: UIWindowScene?
    private var isInFront = true

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        self.scene = scene as? UIWindowScene
        // The page's plugin, which hears of every later tap, isn't there yet.
        if let tapped = options.notificationResponse?.notification.request.identifier {
            // The daily reminder's id in frontend/src/platform/reminder.ts.
            LaunchAction.request(tapped == "1" ? .newEntry : .onThisDay)
        }
        lock.onChange = { [weak self] in self?.update() }
        update()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        isInFront = true
        update()
        Task { await lock.appeared() }
    }

    func sceneWillResignActive(_ scene: UIScene) {
        // Asking for Face ID does this too.
        guard !lock.isAsking else { return }
        isInFront = false
        update()
    }

    /// iOS takes the picture for the app switcher after this.
    func sceneDidEnterBackground(_ scene: UIScene) {
        isInFront = false
        lock.lock()
        update()
    }

    private func update() {
        guard let scene, lock.isLocked || (lock.isEnabled && !isInFront) else {
            guard cover != nil else { return }
            cover?.isHidden = true
            cover = nil
            covered?.makeKey()
            return
        }
        if cover == nil {
            covered = scene.keyWindow
            let window = UIWindow(windowScene: scene)
            window.windowLevel = .alert + 1
            window.rootViewController = UIHostingController(rootView: LockCover(lock: lock))
            window.accessibilityViewIsModal = true
            window.isHidden = false
            cover = window
        }
        if lock.isLocked {
            // Closes the keyboard, and keeps a real one from typing behind the cover.
            covered = scene.windows.first { $0.isKeyWindow && $0 !== cover } ?? covered
            covered?.endEditing(true)
            cover?.makeKey()
        }
    }
}

private struct LockCover: View {
    @ObservedObject var lock: AppLock

    var body: some View {
        LaunchCover().overlay(alignment: .bottom) {
            if lock.isLocked {
                Button("Unlock") { Task { await lock.unlock() } }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    // Journiv blue, as in DESIGN.md.
                    .tint(Color(red: 0x40 / 255, green: 0x5D / 255, blue: 0xE6 / 255))
                    .padding(.bottom, 48)
            }
        }
    }
}
