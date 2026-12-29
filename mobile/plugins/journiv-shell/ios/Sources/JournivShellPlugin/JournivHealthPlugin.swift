import Capacitor
import Foundation

/// The page's way to `HealthData`. The contract is in
/// frontend/docs/features/mobile-app.md.
@objc(JournivHealthPlugin)
public class JournivHealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivHealthPlugin"
    public let jsName = "JournivHealth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDay", returnType: CAPPluginReturnPromise)
    ]

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": HealthData.isAvailable])
    }

    @objc func getDay(_ call: CAPPluginCall) {
        guard let day = Self.interval(call, "start", "end"),
              let night = Self.interval(call, "nightStart", "nightEnd")
        else { return call.reject("Missing or invalid argument") }
        Task {
            do {
                let health = HealthData()
                try await health.askForPermission()
                let items = try await health.items(day: day, night: night)
                call.resolve(["status": "done", "items": items.map { item in
                    var answer: [String: Any] = ["kind": item.kind]
                    answer["minutes"] = item.minutes
                    answer["count"] = item.count
                    return answer
                }])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private static func interval(_ call: CAPPluginCall, _ start: String, _ end: String) -> DateInterval? {
        guard let start = call.getDouble(start), let end = call.getDouble(end), start < end else { return nil }
        return DateInterval(
            start: Date(timeIntervalSince1970: start / 1000), end: Date(timeIntervalSince1970: end / 1000)
        )
    }
}
