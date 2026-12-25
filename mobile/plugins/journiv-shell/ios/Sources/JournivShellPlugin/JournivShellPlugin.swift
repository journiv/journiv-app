import Capacitor
import Foundation

/// What only the shell knows about itself.
@objc(JournivShellPlugin)
public class JournivShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivShellPlugin"
    public let jsName = "JournivShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getDistributionChannel", returnType: CAPPluginReturnPromise)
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
}
