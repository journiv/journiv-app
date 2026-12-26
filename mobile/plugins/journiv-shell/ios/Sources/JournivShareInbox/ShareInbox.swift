import Foundation

/// One use of the share sheet.
public struct SharedContent: Codable, Equatable {
    public struct File: Codable, Equatable {
        /// Its name in the share's folder; once taken, its whole path.
        public var path: String
        public var name: String
        /// The MIME type.
        public var type: String

        public init(path: String, name: String, type: String) {
            self.path = path
            self.name = name
            self.type = type
        }
    }

    public var text: String?
    public var url: String?
    public var files: [File]

    public init(text: String? = nil, url: String? = nil, files: [File] = []) {
        self.text = text
        self.url = url
        self.files = files
    }
}

/// Where the share sheet leaves things for the app, in a folder both can open.
public struct ShareInbox {
    private static let contentFile = "content.json"
    private static let unfinished = "unfinished-"

    private let folder: URL
    private let files = FileManager.default

    public init(folder: URL) {
        self.folder = folder
    }

    /// Nil when this build was signed without the shared folder.
    public init?() {
        guard let group = Bundle.main.infoDictionary?["JournivAppGroup"] as? String,
              let container = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        self.init(folder: container.appending(path: "Shared", directoryHint: .isDirectory))
    }

    /// A folder to copy files into. The app doesn't see it until `add`.
    public func newShare() throws -> URL {
        let share = folder.appending(path: Self.unfinished + UUID().uuidString, directoryHint: .isDirectory)
        try files.createDirectory(at: share, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var folder = folder
        try folder.setResourceValues(excluded)
        return share
    }

    public func add(_ content: SharedContent, in share: URL) throws {
        try JSONEncoder().encode(content).write(to: share.appending(path: Self.contentFile))
        // Sorts by time.
        let milliseconds = Int(Date.now.timeIntervalSince1970 * 1000)
        try files.moveItem(at: share, to: folder.appending(path: "\(milliseconds)-\(UUID().uuidString)"))
    }

    public func discard(_ share: URL) {
        try? files.removeItem(at: share)
    }

    /// What the app hasn't taken yet, oldest first.
    public func waiting() -> [String] {
        names().filter { !$0.hasPrefix(Self.unfinished) }.sorted()
    }

    /// Moves everything into a folder of the app's own, so that nothing is
    /// offered twice, not even if the app can't cope with it and crashes. A share
    /// that can't be moved stays, and doesn't hold up the others.
    public func take(into destination: URL) throws -> [SharedContent] {
        try files.createDirectory(at: destination, withIntermediateDirectories: true)
        removeAbandoned()
        return waiting().compactMap { name in
            let share = destination.appending(path: name, directoryHint: .isDirectory)
            guard (try? files.moveItem(at: folder.appending(path: name), to: share)) != nil,
                  let data = try? Data(contentsOf: share.appending(path: Self.contentFile)),
                  var content = try? JSONDecoder().decode(SharedContent.self, from: data)
            else { return nil }
            for index in content.files.indices {
                content.files[index].path = share.appending(path: content.files[index].path).path
            }
            return content
        }
    }

    /// Also what the share sheet is still copying: `add` then fails, and it asks
    /// to share again.
    /// Moved away in one step first, so that no share can finish in between and
    /// be left out.
    public func removeAll() {
        let removed = folder.appendingPathExtension("removed")
        discard(removed)
        try? files.moveItem(at: folder, to: removed)
        discard(removed)
    }

    /// Left behind when iOS stopped the share sheet. A recent one may still be
    /// copying.
    private func removeAbandoned() {
        for name in names() where name.hasPrefix(Self.unfinished) {
            let share = folder.appending(path: name)
            let changed = try? share.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            if let changed, changed < .now.addingTimeInterval(-86400) { discard(share) }
        }
    }

    private func names() -> [String] {
        (try? files.contentsOfDirectory(atPath: folder.path)) ?? []
    }
}
