import AppIntents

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
