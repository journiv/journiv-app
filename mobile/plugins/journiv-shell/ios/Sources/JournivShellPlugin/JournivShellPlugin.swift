import Capacitor
import Foundation
import JournivLaunch
import JournivShareInbox
import UIKit

/// What only the shell knows about itself.
@objc(JournivShellPlugin)
public class JournivShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivShellPlugin"
    public let jsName = "JournivShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDistributionChannel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "overwriteSavedFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAppLock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAppLock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeLaunchAction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeSharedContent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSharedContent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardSharedContent", returnType: CAPPluginReturnPromise)
    ]

    /// Set by JOURNIV_DISTRIBUTION_CHANNEL in ios/App/Journiv.xcconfig.
    @objc func getDistributionChannel(_ call: CAPPluginCall) {
        guard let channel = Bundle.main.infoDictionary?["JournivDistributionChannel"] as? String,
              !channel.isEmpty
        else {
            call.reject("This build doesn't say where it came from")
            return
        }
        call.resolve(["channel": channel])
    }

    /// Changes parts of a file in place: Capacitor's own plugin can't.
    @objc func overwriteSavedFile(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
              let changes = call.getArray("changes")?.map({ Self.change($0) }),
              !changes.contains(where: { $0 == nil })
        else {
            call.reject("Incomplete request")
            return
        }
        do {
            try SavedFiles(cache: cache).overwrite(path, changes.compactMap { $0 })
            call.resolve()
        } catch {
            call.reject("The file couldn't be changed")
        }
    }

    private static func change(_ value: Any) -> SavedFiles.Change? {
        guard let value = value as? [String: Any], let at = value["at"] as? NSNumber
        else { return nil }
        if let text = value["data"] as? String {
            guard let data = Data(base64Encoded: text) else { return nil }
            return .init(at: at.int64Value, content: .bytes(data))
        }
        guard let length = value["length"] as? NSNumber else { return nil }
        return .init(at: at.int64Value, content: .zeros(length.int64Value))
    }

    private let inbox = ShareInbox()
    /// Taken shares, until the page is done with their files. Not in the folder
    /// for temporary files, which iOS empties.
    private let taken: URL = {
        var folder = URL.applicationSupportDirectory
            .appending(path: "TakenShares", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        try? folder.setResourceValues(excluded)
        return folder
    }()
    /// Shares the page was told about. Each is announced once, so that someone
    /// who stays in the entry they are writing isn't asked again and again.
    @MainActor private var announced: Set<String> = []

    override public func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(announceShares),
            name: UIApplication.didBecomeActiveNotification, object: nil)
        DispatchQueue.main.async {
            LaunchAction.onRequest = { [weak self] in self?.notifyListeners("launchAction", data: [:]) }
            AppLock.shared.onUnlock = LaunchAction.onRequest
        }
    }

    @objc func getAppLock(_ call: CAPPluginCall) {
        Task { @MainActor in Self.resolveAppLock(call) }
    }

    /// Asks for the phone's owner first. The answer says how it is afterwards.
    @objc func setAppLock(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else { return call.reject("Incomplete request") }
        Task { @MainActor in
            await AppLock.shared.setEnabled(enabled)
            Self.resolveAppLock(call)
        }
    }

    @MainActor private static func resolveAppLock(_ call: CAPPluginCall) {
        call.resolve(["available": AppLock.shared.isAvailable, "enabled": AppLock.shared.isEnabled])
    }

    @MainActor @objc private func announceShares() {
        if !newShares().isEmpty { notifyListeners("launchAction", data: [:]) }
    }

    @MainActor private func newShares() -> Set<String> {
        Set(inbox?.waiting() ?? []).subtracting(announced)
    }

    @MainActor private func takeNewShares() -> (action: LaunchAction, requestedAt: Date)? {
        let new = newShares()
        announced.formUnion(new)
        return new.isEmpty ? nil : (.share, Date())
    }

    /// Hands over everything that was shared, once. The page calls
    /// `clearSharedContent` for each file it is done with.
    @objc func takeSharedContent(_ call: CAPPluginCall) {
        do {
            let shares = try inbox?.take(into: taken) ?? []
            call.resolve(["shares": try shares.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) }])
        } catch {
            call.reject("What was shared can't be read", nil, error)
        }
    }

    @objc func clearSharedContent(_ call: CAPPluginCall) {
        guard let paths = call.getArray("paths", String.self) else { return call.reject("Incomplete request") }
        inbox?.remove(paths, from: taken)
        call.resolve()
    }

    /// What was shared for an account that is no longer signed in.
    @objc func discardSharedContent(_ call: CAPPluginCall) {
        inbox?.removeAll()
        try? FileManager.default.removeItem(at: taken)
        call.resolve()
    }

    /// Answers each request once. The event only says there is one: it is lost
    /// when the page isn't running, so the page also asks when it starts.
    @objc func takeLaunchAction(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // The last page may have gone before it took what it was told about.
            if call.getBool("pageStarted") ?? false {
                self.announced = []
                self.inbox?.offerAgain(from: self.taken)
            }
            // Nothing opens, and above all nothing records, behind the lock.
            // Unlocking sends the event again.
            guard !AppLock.shared.isLocked else { return call.resolve([:]) }
            guard let (action, requestedAt) = LaunchAction.take() ?? self.takeNewShares() else {
                call.resolve([:])
                return
            }
            // As JavaScript counts time: a voice note must not start long after.
            call.resolve(["action": action.rawValue, "requestedAt": requestedAt.timeIntervalSince1970 * 1000])
        }
    }
}
