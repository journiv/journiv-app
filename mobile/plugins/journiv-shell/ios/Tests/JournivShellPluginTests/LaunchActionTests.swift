import XCTest
@testable import JournivShellPlugin

@MainActor
final class LaunchActionTests: XCTestCase {
    override func tearDown() async throws {
        LaunchAction.onRequest = nil
        _ = LaunchAction.take()
    }

    func testARequestWaitsForThePageAndIsAnsweredOnce() {
        let before = Date()
        LaunchAction.request(.newVoiceNote)
        let after = Date()
        let taken = LaunchAction.take()
        XCTAssertEqual(taken?.action, .newVoiceNote)
        XCTAssertTrue((before...after).contains(taken?.requestedAt ?? .distantPast))
        XCTAssertNil(LaunchAction.take())
    }

    func testARunningPageIsToldAndGetsTheLatestRequest() {
        var told = 0
        LaunchAction.onRequest = { told += 1 }
        LaunchAction.request(.newVoiceNote)
        LaunchAction.request(.newEntry)
        XCTAssertEqual(told, 2)
        XCTAssertEqual(LaunchAction.take()?.action, .newEntry)
    }
}
