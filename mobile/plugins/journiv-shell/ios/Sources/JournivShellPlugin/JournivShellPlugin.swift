import Capacitor
import Foundation

/// What only the shell knows about itself.
@objc(JournivShellPlugin)
public class JournivShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivShellPlugin"
    public let jsName = "JournivShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDistributionChannel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "overwriteSavedFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeLaunchAction", returnType: CAPPluginReturnPromise)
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

    override public func load() {
        DispatchQueue.main.async {
            LaunchAction.onRequest = { [weak self] in self?.notifyListeners("launchAction", data: [:]) }
        }
    }

    /// Answers each request once. The event only says there is one: it is lost
    /// when the page isn't running, so the page also asks when it starts.
    @objc func takeLaunchAction(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let (action, requestedAt) = LaunchAction.take() else {
                call.resolve([:])
                return
            }
            // As JavaScript counts time: a voice note must not start long after.
            call.resolve(["action": action.rawValue, "requestedAt": requestedAt.timeIntervalSince1970 * 1000])
        }
    }
}
