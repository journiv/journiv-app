import AppIntents
import JournivLaunch

/// For Siri, Spotlight, the Shortcuts app, the Action button and the widgets. They
/// only open the app: the page does the rest (frontend/docs/features/mobile-app.md).
/// The widgets are built with this file too, but iOS runs it in the app.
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
