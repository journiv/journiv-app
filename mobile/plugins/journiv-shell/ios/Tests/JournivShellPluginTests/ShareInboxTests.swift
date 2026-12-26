import XCTest
@testable import JournivShareInbox

final class ShareInboxTests: XCTestCase {
    private var root = URL.temporaryDirectory
    private var folder: URL { root.appending(path: "inbox") }
    private var taken: URL { root.appending(path: "taken") }

    override func setUp() {
        root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    func testHandsOverEachShareOnceInOrder() throws {
        let inbox = ShareInbox(folder: folder)
        XCTAssertEqual(try inbox.take(into: taken), [])

        let first = try inbox.newShare()
        try Data("photo".utf8).write(to: first.appending(path: "1.heic"))
        let photo = SharedContent.File(path: "1.heic", name: "IMG 1.heic", type: "image/heic")
        // Invisible to the app until it is complete.
        XCTAssertEqual(inbox.waiting(), [])
        try inbox.add(SharedContent(files: [photo]), in: first)
        Thread.sleep(forTimeInterval: 0.005)
        let page = SharedContent(text: "A page", url: "https://example.com")
        try inbox.add(page, in: inbox.newShare())
        XCTAssertEqual(inbox.waiting().count, 2)

        let shares = try inbox.take(into: taken)
        XCTAssertEqual(shares.count, 2)
        XCTAssertEqual(shares.last, page)
        let file = try XCTUnwrap(shares.first?.files.first)
        XCTAssertEqual(file.name, "IMG 1.heic")
        XCTAssertEqual(try String(contentsOfFile: file.path, encoding: .utf8), "photo")
        XCTAssertEqual(inbox.waiting(), [])
        XCTAssertEqual(try inbox.take(into: taken), [])
    }

    func testAShareThatCannotBeMovedStaysAndHoldsUpNoOther() throws {
        let inbox = ShareInbox(folder: folder)
        for text in ["One", "Two"] {
            try inbox.add(SharedContent(text: text), in: inbox.newShare())
            Thread.sleep(forTimeInterval: 0.005)
        }
        let second = try XCTUnwrap(inbox.waiting().last)
        // Something in the way of the second one.
        try FileManager.default.createDirectory(
            at: taken.appending(path: second), withIntermediateDirectories: true)

        XCTAssertEqual(try inbox.take(into: taken).map(\.text), ["One"])
        XCTAssertEqual(inbox.waiting(), [second])
        try FileManager.default.removeItem(at: taken)
        XCTAssertEqual(try inbox.take(into: taken).map(\.text), ["Two"])
    }

    func testLeavesOutWhatCannotBeReadAndCleansUp() throws {
        let inbox = ShareInbox(folder: folder)
        try FileManager.default.createDirectory(
            at: folder.appending(path: "1-broken"), withIntermediateDirectories: true)
        let copying = try inbox.newShare()
        let abandoned = try inbox.newShare()
        try FileManager.default.setAttributes(
            [.modificationDate: Date.now.addingTimeInterval(-90_000)], ofItemAtPath: abandoned.path)

        XCTAssertEqual(try inbox.take(into: taken), [])
        XCTAssertEqual(inbox.waiting(), [])
        XCTAssertTrue(FileManager.default.fileExists(atPath: copying.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: abandoned.path))
    }

    func testRemoveAllAlsoStopsWhatIsBeingCopied() throws {
        let inbox = ShareInbox(folder: folder)
        inbox.removeAll()
        try inbox.add(SharedContent(text: "Old"), in: inbox.newShare())
        let copying = try inbox.newShare()
        inbox.removeAll()
        XCTAssertEqual(inbox.waiting(), [])
        XCTAssertThrowsError(try inbox.add(SharedContent(text: "Late"), in: copying))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), [])

        let new = SharedContent(text: "New")
        try inbox.add(new, in: inbox.newShare())
        XCTAssertEqual(try inbox.take(into: taken), [new])
    }
}
