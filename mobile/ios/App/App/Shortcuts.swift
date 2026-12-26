import AppIntents
import JournivShellPlugin

/// For Siri, Spotlight, the Shortcuts app and the Action button. They only open
/// the app: the page does the rest (frontend/docs/features/mobile-app.md).
struct NewEntryIntent: AppIntent {
    static let title: LocalizedStringResource = "New Entry"
    static let description = IntentDescription("Opens Journiv with an empty entry.")
    static let openAppWhenRun = true

    @MainActor func perform() async throws -> some IntentResult {
        LaunchAction.request(.newEntry)
        return .result()
    }
}

struct NewVoiceNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "New Voice Note"
    static let description = IntentDescription("Opens Journiv with an empty entry and starts recording.")
    static let openAppWhenRun = true

    @MainActor func perform() async throws -> some IntentResult {
        LaunchAction.request(.newVoiceNote)
        return .result()
    }
}

/// Every phrase must name the app. The German ones are in AppShortcuts.xcstrings.
struct JournivShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: NewVoiceNoteIntent(),
            phrases: [
                "New voice note in \(.applicationName)",
                "Record a voice note in \(.applicationName)",
                "Start a voice note in \(.applicationName)"
            ],
            shortTitle: "New Voice Note",
            systemImageName: "mic")
        AppShortcut(
            intent: NewEntryIntent(),
            phrases: [
                "New entry in \(.applicationName)",
                "New \(.applicationName) entry",
                "Write in \(.applicationName)"
            ],
            shortTitle: "New Entry",
            systemImageName: "square.and.pencil")
    }
}
