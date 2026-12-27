import XCTest
@testable import JournivShellPlugin

@available(iOS 26.0, *)
final class SpeechToTextTests: XCTestCase {
    func testAnUnknownLanguageHasNoModel() async {
        let speech = await SpeechToText(language: Locale(identifier: "tlh"))
        XCTAssertNil(speech)
    }

    func testAFileItCannotReadIsNotReportedAsSilence() async throws {
        // Not every simulator has a model.
        guard let speech = await SpeechToText(language: Locale(identifier: "en_US")) else {
            throw XCTSkip("No speech model here")
        }
        let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).webm")
        try Data([0x1A, 0x45, 0xDF, 0xA3]).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        do {
            _ = try await speech.transcribe(file)
            XCTFail("Read a file that isn't audio")
        } catch SpeechFailure.unreadableAudio {}
    }

    func testLanguagesAreNamedAsThePageNamesThem() async throws {
        let languages = await SpeechToText.languages()
        try XCTSkipIf(languages.isEmpty, "No speech model here")
        XCTAssertTrue(languages.contains("en-US"))
        XCTAssertEqual(languages, Array(Set(languages)).sorted())

        let known = await SpeechToText.preferredLanguage(["tlh", "de-DE", "en-US"])
        XCTAssertEqual(known, "de-DE")
        let unknown = await SpeechToText.preferredLanguage(["tlh"])
        XCTAssertNil(unknown)
    }

    func testThePageCanOnlyNameAFileInTheFolder() {
        let folder = JournivSpeechPlugin.folder.path()
        XCTAssertEqual(JournivSpeechPlugin.recording("a.m4a")?.path(), folder + "/a.m4a")
        for name in [nil, "", ".", "..", "../Preferences/a.plist", "/etc/hosts"] {
            XCTAssertNil(JournivSpeechPlugin.recording(name), name ?? "nil")
        }
    }
}
