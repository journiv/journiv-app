import XCTest
@testable import JournivShellPlugin

@MainActor
final class AppLockTests: XCTestCase {
    private let suite = "AppLockTests"
    private var settings: UserDefaults!
    private var hasPasscode = true
    private var isOwner = true
    private var questions = 0

    override func setUp() async throws {
        settings = UserDefaults(suiteName: suite)
        settings.removePersistentDomain(forName: suite)
    }

    private func start() -> AppLock {
        AppLock(settings: settings, hasPasscode: { self.hasPasscode }, ask: { _ in
            self.questions += 1
            return self.isOwner
        })
    }

    private func startLocked() async -> AppLock {
        await start().setEnabled(true)
        questions = 0
        return start()
    }

    func testIsOffUntilSomeoneTurnsItOn() async {
        let lock = start()
        XCTAssertFalse(lock.isEnabled)
        lock.lock()
        await lock.appeared()
        XCTAssertFalse(lock.isLocked)
        XCTAssertEqual(questions, 0)
    }

    func testTurningItOnOrOffTakesTheOwner() async {
        let lock = start()
        isOwner = false
        await lock.setEnabled(true)
        XCTAssertFalse(lock.isEnabled)
        isOwner = true
        await lock.setEnabled(true)
        XCTAssertTrue(lock.isEnabled)
        XCTAssertFalse(lock.isLocked)
        isOwner = false
        await lock.setEnabled(false)
        XCTAssertTrue(lock.isEnabled)
        isOwner = true
        await lock.setEnabled(false)
        XCTAssertFalse(lock.isEnabled)
    }

    func testCantBeTurnedOnWithoutAPasscode() async {
        hasPasscode = false
        let lock = start()
        await lock.setEnabled(true)
        XCTAssertFalse(lock.isEnabled)
        XCTAssertFalse(lock.isAvailable)
    }

    func testLocksAtTheStartAndWhenLeft() async {
        let lock = await startLocked()
        var unlocked = 0
        lock.onUnlock = { unlocked += 1 }
        XCTAssertTrue(lock.isLocked)
        await lock.appeared()
        XCTAssertFalse(lock.isLocked)
        lock.lock()
        XCTAssertTrue(lock.isLocked)
        await lock.appeared()
        XCTAssertFalse(lock.isLocked)
        XCTAssertEqual(unlocked, 2)
    }

    func testAsksOnceByItselfEachTimeTheAppIsOpened() async {
        let lock = await startLocked()
        isOwner = false
        await lock.appeared()
        await lock.appeared()
        XCTAssertEqual(questions, 1)
        XCTAssertTrue(lock.isLocked)
        await lock.unlock()
        XCTAssertEqual(questions, 2)
        lock.lock()
        await lock.appeared()
        XCTAssertEqual(questions, 3)
    }

    func testOpensWhenThePhoneNoLongerHasAPasscode() async {
        let lock = await startLocked()
        hasPasscode = false
        await lock.appeared()
        XCTAssertFalse(lock.isLocked)
        XCTAssertEqual(questions, 0)
    }
}
