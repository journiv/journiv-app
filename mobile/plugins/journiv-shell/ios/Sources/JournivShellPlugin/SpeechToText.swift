import AVFoundation
import Speech

/// Turns a voice note into text on the phone. Neither the audio nor the text
/// leaves it: both of Apple's models used here only run on the device.
@available(iOS 26.0, macOS 26.0, *)
struct SpeechToText {
    /// `transcriber` is the better model. Older phones and more languages only
    /// have `dictation`, the keyboard's.
    enum Model: String, CaseIterable {
        case transcriber, dictation
    }

    let locale: Locale
    let model: Model

    /// Every language some model on this phone knows, as in "en-US".
    static func languages() async -> [String] {
        var locales = await DictationTranscriber.supportedLocales
        if SpeechTranscriber.isAvailable { locales += await SpeechTranscriber.supportedLocales }
        return Set(locales.map { $0.identifier(.bcp47) }).sorted()
    }

    /// The first of the phone's own languages that a model knows.
    static func preferredLanguage(_ wanted: [String] = Locale.preferredLanguages) async -> String? {
        for language in wanted {
            if let speech = await SpeechToText(language: Locale(identifier: language)) {
                return speech.locale.identifier(.bcp47)
            }
        }
        return nil
    }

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

    func support() async -> SpeechSupport {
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

    func transcribe(_ file: URL) async throws -> String {
        // It can't open WebM, which the page records where the phone offers it.
        guard let audio = try? AVAudioFile(forReading: file) else { throw SpeechFailure.unreadableAudio }
        switch await support() {
        case .ready: break
        case .needsDownload: throw SpeechFailure.needsDownload
        case .unsupported: throw SpeechFailure.unsupported
        }
        let module = module()
        let analyzer = SpeechAnalyzer(modules: [module.any])
        async let text = module.text()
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
        return try await text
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

        /// The pieces bring their own spaces, which not every language has.
        func text() async throws -> String {
            var text = ""
            switch self {
            case .transcriber(let module):
                for try await result in module.results where result.isFinal {
                    text += String(result.text.characters)
                }
            case .dictation(let module):
                for try await result in module.results where result.isFinal {
                    text += String(result.text.characters)
                }
            }
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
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
