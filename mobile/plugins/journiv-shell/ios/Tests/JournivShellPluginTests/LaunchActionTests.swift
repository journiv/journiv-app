import XCTest
@testable import JournivShellPlugin

@MainActor
final class LaunchActionTests: XCTestCase {
    override func tearDown() async throws {
        LaunchAction.onRequest = nil
        _ = LaunchAction.take()
    }

    func testARequestWaitsForThePageAndIsAnsweredOnce() {
        LaunchAction.request(.newVoiceNote)
        XCTAssertEqual(LaunchAction.take(), .newVoiceNote)
        XCTAssertNil(LaunchAction.take())
    }

    func testARunningPageIsToldAndGetsTheLatestRequest() {
        var told = 0
        LaunchAction.onRequest = { told += 1 }
        LaunchAction.request(.newVoiceNote)
        LaunchAction.request(.newEntry)
        XCTAssertEqual(told, 2)
        XCTAssertEqual(LaunchAction.take(), .newEntry)
    }
}
