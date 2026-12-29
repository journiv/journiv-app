import AppIntents
import SwiftUI
import WidgetKit

// They show nothing of the journal: anyone can see a widget, also with app lock on.
@main
struct JournivWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        NewEntryWidget()
        NewVoiceNoteWidget()
        if #available(iOS 18, *) {
            NewEntryControl()
            NewVoiceNoteControl()
        }
    }
}

// MARK: - Home Screen

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Today", provider: Days()) { day in
            TodayView(date: day.date).containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Journiv")
        .description("Start a new entry or a voice note.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private struct Day: TimelineEntry {
    let date: Date
}

/// The date changes at midnight.
private struct Days: TimelineProvider {
    func placeholder(in context: Context) -> Day { Day(date: .now) }

    func getSnapshot(in context: Context, completion: @escaping (Day) -> Void) {
        completion(Day(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Day>) -> Void) {
        let today = Calendar.current.startOfDay(for: .now)
        let days = (0..<7).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: today) }
        completion(Timeline(entries: days.map(Day.init), policy: .atEnd))
    }
}

private struct TodayView: View {
    let date: Date
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode

    var body: some View {
        if family == .systemMedium {
            HStack(spacing: 16) {
                today.frame(width: 88).frame(maxHeight: .infinity, alignment: .top)
                VStack(spacing: 8) { buttons.labelStyle(.titleAndIcon) }
            }
        } else {
            VStack(alignment: .leading) {
                today
                Spacer(minLength: 8)
                HStack(spacing: 8) { buttons.labelStyle(.iconOnly).imageScale(.large) }.frame(height: 48)
            }
        }
    }

    private var today: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(date, format: .dateTime.weekday(.wide))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(date, format: .dateTime.day())
                .font(.system(size: 44, weight: .semibold))
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var buttons: some View {
        Button(intent: NewEntryIntent()) { NewEntryLabel() }
            // Tinted and clear Home Screens make every colour the same one.
            .buttonStyle(Tile(isMain: renderingMode == .fullColor))
        Button(intent: NewVoiceNoteIntent()) { NewVoiceNoteLabel() }
            .buttonStyle(Tile(isMain: false))
    }
}

private struct Tile: ButtonStyle {
    let isMain: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .lineLimit(2)
            .minimumScaleFactor(0.8)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(isMain ? AnyShapeStyle(.white) : AnyShapeStyle(.primary))
            .background(
                isMain ? AnyShapeStyle(Color.brand) : AnyShapeStyle(.quaternary),
                in: .rect(cornerRadius: 14))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

private extension Color {
    /// Journiv blue, as in DESIGN.md.
    static let brand = Color(red: 0x40 / 255, green: 0x5D / 255, blue: 0xE6 / 255)
}

private struct NewEntryLabel: View {
    var body: some View { Label("New Entry", systemImage: "square.and.pencil") }
}

private struct NewVoiceNoteLabel: View {
    var body: some View { Label("New Voice Note", systemImage: "mic") }
}

// MARK: - Lock Screen

struct NewEntryWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NewEntry", provider: Days()) { _ in
            Round { Button(intent: NewEntryIntent()) { NewEntryLabel().fillingTheCircle() } }
        }
        .configurationDisplayName("New Entry")
        .description("Opens Journiv with an empty entry.")
        .supportedFamilies([.accessoryCircular])
    }
}

struct NewVoiceNoteWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NewVoiceNote", provider: Days()) { _ in
            Round { Button(intent: NewVoiceNoteIntent()) { NewVoiceNoteLabel().fillingTheCircle() } }
        }
        .configurationDisplayName("New Voice Note")
        .description("Opens Journiv with an empty entry and starts recording.")
        .supportedFamilies([.accessoryCircular])
    }
}

private extension View {
    /// Inside the button, or only the symbol would be one, and a tap beside it
    /// would just open the app.
    func fillingTheCircle() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.circle)
    }
}

private struct Round<Content: View>: View {
    @ViewBuilder let button: Content

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            button
                .buttonStyle(.plain)
                .labelStyle(.iconOnly)
                .font(.title2.weight(.medium))
        }
        .containerBackground(.clear, for: .widget)
    }
}

// MARK: - Control Center, and the two buttons at the bottom of the Lock Screen

@available(iOS 18, *)
struct NewEntryControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "NewEntryControl") {
            ControlWidgetButton(action: NewEntryIntent()) { NewEntryLabel() }
        }
        .displayName("New Entry")
        .description("Opens Journiv with an empty entry.")
    }
}

@available(iOS 18, *)
struct NewVoiceNoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "NewVoiceNoteControl") {
            ControlWidgetButton(action: NewVoiceNoteIntent()) { NewVoiceNoteLabel() }
        }
        .displayName("New Voice Note")
        .description("Opens Journiv with an empty entry and starts recording.")
    }
}
