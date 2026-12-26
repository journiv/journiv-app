import XCTest
@testable import JournivShellPlugin

final class SavedFilesTests: XCTestCase {
    private var cache: URL!
    private var files: SavedFiles { SavedFiles(cache: cache) }
    private let video = "downloads/a/video.mp4"

    override func setUpWithError() throws {
        cache = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try save(video, "0123456789")
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: cache)
    }

    private func save(_ path: String, _ text: String) throws {
        let file = cache.appendingPathComponent(path)
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: file)
    }

    private func text(_ path: String) throws -> String {
        String(decoding: try Data(contentsOf: cache.appendingPathComponent(path)), as: UTF8.self)
    }

    private func bytes(_ at: Int64, _ text: String) -> SavedFiles.Change {
        .init(at: at, content: .bytes(Data(text.utf8)))
    }

    private func zeros(_ at: Int64, _ count: Int64) -> SavedFiles.Change {
        .init(at: at, content: .zeros(count))
    }

    func testWritesOverPartsAndKeepsTheSize() throws {
        try files.overwrite(video, [bytes(1, "free"), zeros(8, 2)])
        XCTAssertEqual(try text(video), "0free567\0\0")
    }

    func testFillsMoreThanItHoldsInMemory() throws {
        let large = cache.appendingPathComponent("downloads/a/large")
        try Data(repeating: 1, count: 200_000).write(to: large)
        try files.overwrite("downloads/a/large", [zeros(1, 199_998)])
        XCTAssertEqual(try Data(contentsOf: large), Data([1]) + Data(count: 199_998) + Data([1]))
    }

    func testWritesNothingIfAPartIsOutsideTheFile() throws {
        for bad in [bytes(9, "ab"), bytes(-1, "a"), zeros(0, -1), zeros(.max, 5), zeros(5, .max)] {
            XCTAssertThrowsError(try files.overwrite(video, [bytes(0, "x"), bad]))
        }
        XCTAssertEqual(try text(video), "0123456789")
    }

    func testRefusesEverythingOutsideTheFolder() throws {
        try save("other/secret", "0123456789")
        try save("downloads-too/secret", "0123456789")
        let manager = FileManager.default
        try manager.createSymbolicLink(
            at: cache.appendingPathComponent("downloads/link"),
            withDestinationURL: cache.appendingPathComponent("other/secret"))
        try manager.createSymbolicLink(
            at: cache.appendingPathComponent("downloads/folder"),
            withDestinationURL: cache.appendingPathComponent("other"))
        for path in [
            "other/secret", "downloads/../other/secret", "downloads/a/../../other/secret",
            "downloads-too/secret", "downloads/link", "downloads/folder/secret",
            "downloads", "downloads/a", "downloads/missing", "", "../other/secret",
        ] {
            XCTAssertThrowsError(try files.overwrite(path, [bytes(0, "x")]), path)
        }
        XCTAssertEqual(try text("other/secret"), "0123456789")
        XCTAssertEqual(try text("downloads-too/secret"), "0123456789")
    }
}
