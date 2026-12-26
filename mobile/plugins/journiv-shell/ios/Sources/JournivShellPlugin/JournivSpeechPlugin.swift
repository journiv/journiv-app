import Capacitor
import Foundation

/// The page's way to `SpeechToText`. The contract is in
/// frontend/docs/features/mobile-app.md.
@objc(JournivSpeechPlugin)
public class JournivSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivSpeechPlugin"
    public let jsName = "JournivSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getLanguages", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSupport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "install", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise)
    ]

    /// Where the page puts a recording for `transcribe`.
    static let folder = URL.cachesDirectory.appending(path: "speech")

    /// Recordings are private, so one left by an app that was closed goes.
    override public func load() {
        try? FileManager.default.removeItem(at: Self.folder)
    }

    @objc func getLanguages(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return call.resolve(["languages": []]) }
        Task {
            var answer: [String: Any] = ["languages": await SpeechToText.languages()]
            answer["preferred"] = await SpeechToText.preferredLanguage()
            call.resolve(answer)
        }
    }

    @objc func getSupport(_ call: CAPPluginCall) {
        answer(call) { speech in ["status": await speech.support().rawValue] }
    }

    @objc func install(_ call: CAPPluginCall) {
        answer(call) { speech in
            try await speech.install()
            return ["status": await speech.support().rawValue]
        }
    }

    @objc func transcribe(_ call: CAPPluginCall) {
        guard let file = Self.recording(call.getString("file")) else {
            return call.reject("Missing or invalid argument")
        }
        answer(call, finally: { try? FileManager.default.removeItem(at: file) }) { speech in
            do {
                return ["status": "done", "text": try await speech.transcribe(file)]
            } catch let failure as SpeechFailure {
                return ["status": failure.rawValue]
            }
        }
    }

    /// A file name only: the page can't point to anything outside the folder.
    static func recording(_ name: String?) -> URL? {
        guard let name, !name.isEmpty, name != ".", name != "..", !name.contains("/") else { return nil }
        return folder.appending(path: name)
    }

    /// Runs `work` with the model for the call's language and sends its result.
    private func answer(
        _ call: CAPPluginCall, finally: @escaping () -> Void = {},
        _ work: @escaping (SpeechModel) async throws -> [String: Any]
    ) {
        guard let language = call.getString("language") else {
            finally()
            return call.reject("Missing or invalid argument")
        }
        Task {
            defer { finally() }
            guard #available(iOS 26.0, *),
                  let speech = await SpeechToText(language: Locale(identifier: language))
            else { return call.resolve(["status": "unsupported"]) }
            do {
                call.resolve(try await work(speech))
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}

/// What the plugin needs of `SpeechToText`, in terms older versions of iOS know.
protocol SpeechModel {
    func support() async -> SpeechSupport
    func install() async throws
    func transcribe(_ file: URL) async throws -> String
}

enum SpeechSupport: String {
    case ready
    /// Apple's model for the language has to be downloaded first.
    case needsDownload
    case unsupported
}

enum SpeechFailure: String, Error {
    case unsupported, needsDownload, unreadableAudio
}

@available(iOS 26.0, *)
extension SpeechToText: SpeechModel {}
