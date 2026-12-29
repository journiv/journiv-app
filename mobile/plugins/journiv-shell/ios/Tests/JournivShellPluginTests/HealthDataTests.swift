import XCTest
@testable import JournivShellPlugin

final class HealthDataTests: XCTestCase {
    private let night = DateInterval(start: Date(timeIntervalSince1970: 0), duration: 600 * 60)

    private func interval(_ from: Double, _ to: Double) -> DateInterval {
        DateInterval(
            start: Date(timeIntervalSince1970: from * 60), end: Date(timeIntervalSince1970: to * 60)
        )
    }

    // Proves: a night that the phone and the watch both recorded counts once.
    func testOverlapsCountOnce() {
        let asleep = [interval(100, 200), interval(150, 250), interval(120, 130), interval(300, 310)]
        XCTAssertEqual(HealthData.minutes(asleep, within: night), 160)
    }

    // Proves: only the part inside the night counts.
    func testOnlyWithinTheNight() {
        XCTAssertEqual(HealthData.minutes([interval(-50, 20), interval(590, 700)], within: night), 30)
        XCTAssertEqual(HealthData.minutes([], within: night), 0)
    }
}
