import JournivShareInbox
import UIKit
import UniformTypeIdentifiers

/// "Journiv" in the share sheet. It copies what was shared to where the app can
/// find it and opens the app; the page adds it to a new entry
/// (frontend/docs/features/mobile-app.md). It has no account and no network.
final class ShareViewController: UIViewController {
    private enum Failure: Error { case nothingUsable, tooLarge }

    /// More than the page can hold in memory.
    private static let largestShare = 500_000_000

    private var work: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let spinner = UIActivityIndicatorView(style: .large)
        spinner.startAnimating()
        let label = UILabel()
        label.text = String(localized: "Adding to Journiv…")
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        let cancel = UIButton(configuration: .plain(), primaryAction: UIAction(
            title: String(localized: "Cancel")) { [weak self] _ in self?.cancel() })
        let stack = UIStackView(arrangedSubviews: [spinner, label, cancel])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])

        work = Task { await share() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Swiped away while still copying.
        work?.cancel()
    }

    private func cancel() {
        work?.cancel()
        extensionContext?.cancelRequest(withError: CancellationError())
    }

    private func share() async {
        do {
            try await save()
        } catch {
            if Task.isCancelled { return }
            let message = switch error {
            case Failure.nothingUsable: String(localized: "Journiv can take photos, videos, links and text.")
            case Failure.tooLarge: String(localized: "This is too large to share. Add it from within Journiv instead.")
            default: String(localized: "This couldn’t be shared. Try again.")
            }
            finish(saying: message)
            return
        }
        if await openApp() {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            finish(saying: String(localized: "Open Journiv to finish your entry."))
        }
    }

    private func save() async throws {
        guard let inbox = ShareInbox() else { throw CocoaError(.fileNoSuchFile) }
        let folder = try inbox.newShare()
        do {
            let content = try await content(savingFilesIn: folder)
            try Task.checkCancellation()
            try inbox.add(content, in: folder)
        } catch {
            inbox.discard(folder)
            throw error
        }
    }

    private func content(savingFilesIn folder: URL) async throws -> SharedContent {
        let items = (extensionContext?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
        var content = SharedContent()
        var size = 0
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            try Task.checkCancellation()
            if let type = provider.registeredTypeIdentifiers.first(where: Self.isMedia) {
                let (file, bytes) = try await Self.copy(
                    provider, type: type, to: folder, number: content.files.count + 1)
                size += bytes
                guard size <= Self.largestShare else { throw Failure.tooLarge }
                content.files.append(file)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL
                if let url, !url.isFileURL { content.url = url.absoluteString }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                      let text = try await Self.text(from: provider) {
                content.text = [content.text, text].compactMap { $0 }.joined(separator: "\n")
            }
        }
        // For a web page this is its title.
        if content.text == nil {
            content.text = items.lazy.compactMap { $0.attributedContentText?.string }.first { !$0.isEmpty }
        }
        guard content != SharedContent() else { throw Failure.nothingUsable }
        return content
    }

    private static func isMedia(_ identifier: String) -> Bool {
        guard let type = UTType(identifier) else { return false }
        return type.conforms(to: .image) || type.conforms(to: .movie)
    }

    /// Not with `loadObject(ofClass:)`: it can't read the text Safari shares.
    private static func text(from provider: NSItemProvider) async throws -> String? {
        switch try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) {
        case let text as String: text
        case let text as NSAttributedString: text.string
        case let data as Data: String(data: data, encoding: .utf8)
        case let file as URL: try String(contentsOf: file, encoding: .utf8)
        default: nil
        }
    }

    /// Copies the file without loading it: iOS gives the share sheet little
    /// memory.
    private static func copy(
        _ provider: NSItemProvider, type: String, to folder: URL, number: Int
    ) async throws -> (SharedContent.File, Int) {
        let name = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { source, error in
                // iOS removes the file when this returns.
                continuation.resume(with: Result {
                    guard let source else { throw error ?? Failure.nothingUsable }
                    let ending = source.pathExtension
                    let copy = folder.appending(path: "\(number).\(ending)")
                    try FileManager.default.copyItem(at: source, to: copy)
                    let size = try copy.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                    let file = SharedContent.File(
                        path: copy.lastPathComponent,
                        name: name.map { $0.hasSuffix(".\(ending)") ? $0 : "\($0).\(ending)" }
                            ?? source.lastPathComponent,
                        type: (UTType(filenameExtension: ending) ?? UTType(type))?.preferredMIMEType
                            ?? "application/octet-stream")
                    return (file, size)
                })
            }
        }
    }

    /// iOS has no direct way for a share sheet to open its app. If this one stops
    /// working, the app still finds the share the next time it is opened.
    private func openApp() async -> Bool {
        guard let scheme = Bundle.main.infoDictionary?["JournivAppScheme"] as? String,
              let url = URL(string: "\(scheme)://share")
        else { return false }
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication { return await application.open(url) }
            responder = current.next
        }
        return false
    }

    private func finish(saying message: String) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [weak self] _ in
            self?.extensionContext?.completeRequest(returningItems: nil)
        })
        present(alert, animated: true)
    }
}
