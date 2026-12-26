import Foundation

/// What a shortcut asked the app to open. It waits here until the page takes it.
public enum LaunchAction: String {
    case newEntry, newVoiceNote

    @MainActor private static var waiting: LaunchAction?
    @MainActor static var onRequest: (() -> Void)?

    @MainActor public static func request(_ action: LaunchAction) {
        waiting = action
        onRequest?()
    }

    @MainActor static func take() -> LaunchAction? {
        defer { waiting = nil }
        return waiting
    }
}
