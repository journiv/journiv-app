import Foundation

/// What a shortcut or the share sheet asked the app to open. It waits here until the page takes it.
public enum LaunchAction: String {
    case newEntry, newVoiceNote, share

    @MainActor private static var waiting: (action: LaunchAction, requestedAt: Date)?
    @MainActor static var onRequest: (() -> Void)?

    @MainActor public static func request(_ action: LaunchAction) {
        waiting = (action, Date())
        onRequest?()
    }

    @MainActor static func take() -> (action: LaunchAction, requestedAt: Date)? {
        defer { waiting = nil }
        return waiting
    }
}
