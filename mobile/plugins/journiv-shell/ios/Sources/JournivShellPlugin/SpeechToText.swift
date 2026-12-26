import AVFoundation
import CoreMedia
import Speech

/// Turns a voice note into text on the phone. Neither the audio nor the text
/// leaves it: both of Apple's models used here only run on the device.
@available(iOS 26.0, macOS 26.0, *)
struct SpeechToText {
    enum Support: String {
        case ready
        /// Apple's model for the language has to be downloaded first.
        case needsDownload
        case unsupported
    }

    /// `transcriber` is the better model. Older phones and more languages only
    /// have `dictation`, the keyboard's.
    enum Model: String, CaseIterable {
        case transcriber, dictation
    }

    struct Segment: Equatable {
        let text: String
        let start: Double
        let end: Double
    }

    enum Failure: Error {
        case unsupported, needsDownload, unreadableAudio
    }

    let locale: Locale
    let model: Model

    /// Nil when no model on this phone knows the language.
    init?(language: Locale) async {
        for model in Model.allCases {
            if let made = await SpeechToText(language: language, model: model) {
                self = made
                return
            }
        }
        return nil
    }

    init?(language: Locale, model: Model) async {
        let found: Locale? = switch model {
        case .transcriber where !SpeechTranscriber.isAvailable: nil
        case .transcriber: await SpeechTranscriber.supportedLocale(equivalentTo: language)
        case .dictation: await DictationTranscriber.supportedLocale(equivalentTo: language)
        }
        guard let found else { return nil }
        locale = found
        self.model = model
    }

    func support() async -> Support {
        await reserve()
        return switch await AssetInventory.status(forModules: [module().any]) {
        case .installed: .ready
        case .supported, .downloading: .needsDownload
        default: .unsupported
        }
    }

    /// Even a model that is on the phone counts as missing until the app has
    /// reserved its language. Reserving downloads nothing. An app may hold a few
    /// languages at a time, so another one makes room.
    private func reserve() async {
        let reserved = await AssetInventory.reservedLocales
        guard !reserved.contains(where: { $0.identifier == locale.identifier }) else { return }
        if reserved.count >= AssetInventory.maximumReservedLocales, let oldest = reserved.first {
            _ = await AssetInventory.release(reservedLocale: oldest)
        }
        _ = try? await AssetInventory.reserve(locale: locale)
    }

    /// Downloads Apple's model for the language, if it isn't there yet.
    func install() async throws {
        try await AssetInventory
            .assetInstallationRequest(supporting: [module().any])?.downloadAndInstall()
    }

    func transcribe(_ file: URL) async throws -> [Segment] {
        // It can't open WebM, which the page records where the phone offers it.
        guard let audio = try? AVAudioFile(forReading: file) else { throw Failure.unreadableAudio }
        switch await support() {
        case .ready: break
        case .needsDownload: throw Failure.needsDownload
        case .unsupported: throw Failure.unsupported
        }
        let module = module()
        let analyzer = SpeechAnalyzer(modules: [module.any])
        async let segments = module.segments()
        do {
            if let end = try await analyzer.analyzeSequence(from: audio) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        } catch {
            await analyzer.cancelAndFinishNow()
            throw error
        }
        return try await segments
    }

    private enum Module {
        case transcriber(SpeechTranscriber)
        case dictation(DictationTranscriber)

        var any: any SpeechModule {
            switch self {
            case .transcriber(let module): module
            case .dictation(let module): module
            }
        }

        func segments() async throws -> [Segment] {
            var found: [Segment] = []
            switch self {
            case .transcriber(let module):
                for try await result in module.results where result.isFinal {
                    found.append(Segment(result.text, result.range))
                }
            case .dictation(let module):
                for try await result in module.results where result.isFinal {
                    found.append(Segment(result.text, result.range))
                }
            }
            return found.filter { !$0.text.isEmpty }
        }
    }

    private func module() -> Module {
        switch model {
        case .transcriber:
            .transcriber(SpeechTranscriber(
                locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: []))
        case .dictation:
            .dictation(DictationTranscriber(
                locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                reportingOptions: [], attributeOptions: []))
        }
    }
}

@available(iOS 26.0, macOS 26.0, *)
private extension SpeechToText.Segment {
    init(_ text: AttributedString, _ range: CMTimeRange) {
        self.init(
            text: String(text.characters).trimmingCharacters(in: .whitespacesAndNewlines),
            start: range.start.seconds, end: range.end.seconds)
    }
}
