import Foundation

/// Files the page saved to share them, in the app's cache.
struct SavedFiles {
    enum Failure: Error { case outside, range }

    struct Change {
        let at: Int64
        let content: Content
        enum Content {
            case bytes(Data)
            case zeros(Int64)
        }
        var length: Int64 {
            switch content {
            case .bytes(let data): Int64(data.count)
            case .zeros(let count): count
            }
        }
    }

    let cache: URL

    /// Writes over parts of a file in `downloads`, whose size stays the same.
    /// Nothing is written unless all of it fits.
    func overwrite(_ path: String, _ changes: [Change]) throws {
        let file = try locate(path)
        let handle = try FileHandle(forUpdating: file)
        defer { try? handle.close() }
        let size = Int64(try handle.seekToEnd())
        for change in changes {
            guard change.at >= 0, change.length >= 0, change.length <= size,
                  change.at <= size - change.length
            else { throw Failure.range }
        }
        let zeros = Data(count: 1 << 16)
        for change in changes {
            try handle.seek(toOffset: UInt64(change.at))
            switch change.content {
            case .bytes(let data): try handle.write(contentsOf: data)
            case .zeros(var left):
                while left > 0 {
                    let count = min(left, Int64(zeros.count))
                    try handle.write(contentsOf: zeros.prefix(Int(count)))
                    left -= count
                }
            }
        }
    }

    /// Where `path` really is, after `..` and links.
    private func locate(_ path: String) throws -> URL {
        let folder = cache.appendingPathComponent("downloads", isDirectory: true)
            .resolvingSymlinksInPath().standardizedFileURL.pathComponents
        let file = cache.appendingPathComponent(path)
            .resolvingSymlinksInPath().standardizedFileURL
        let parts = file.pathComponents
        guard parts.count > folder.count, Array(parts.prefix(folder.count)) == folder,
              try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        else { throw Failure.outside }
        return file
    }
}
