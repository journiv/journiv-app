import Capacitor
import Foundation

/// What only the shell knows about itself.
@objc(JournivShellPlugin)
public class JournivShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivShellPlugin"
    public let jsName = "JournivShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDistributionChannel", returnType: CAPPluginReturnPromise),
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
