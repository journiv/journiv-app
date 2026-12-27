import Capacitor
import Foundation

/// The page's way to `AuthService`.
@objc(JournivAuthPlugin)
public class JournivAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JournivAuthPlugin"
    public let jsName = "JournivAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "probeServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startOidc", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refresh", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "changePassword", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSession", returnType: CAPPluginReturnPromise)
    ]

    private static let probePaths = ["/api/v1/instance/config", "/api/v1/health"]
    private let auth = AuthService()

    @objc func probeServer(_ call: CAPPluginCall) {
        answer(call) { server in
            guard let path = call.getString("path"), Self.probePaths.contains(path) else {
                throw InvalidCall()
            }
            return await self.auth.probe(server, path: path)
        }
    }

    @objc func login(_ call: CAPPluginCall) {
        answer(call) { server in
            try await self.auth.login(
                server, email: try call.required("email"), password: try call.required("password"))
        }
    }

    @objc func changePassword(_ call: CAPPluginCall) {
        answer(call) { server in
            try await self.auth.changePassword(
                server,
                accessToken: try call.required("accessToken"),
                current: try call.required("currentPassword"),
                new: try call.required("newPassword"))
        }
    }

    @objc func refresh(_ call: CAPPluginCall) {
        answer(call) { server in await self.auth.refresh(server) }
    }

    @objc func clearSession(_ call: CAPPluginCall) {
        answer(call) { server in
            try await self.auth.clearSession(server)
            return [:]
        }
    }

    @objc func startOidc(_ call: CAPPluginCall) {
        answer(call) { server in
            guard let origin = ServerAddress(call.getString("oidcOrigin")) else { throw InvalidCall() }
            let request = SingleSignOnRequest()
            do {
                let callback = try await self.openSignIn(
                    request.loginURL(origin: origin), asksWho: self.auth.asksWhoSignsIn(server))
                switch request.outcome(of: callback) {
                case .ticket(let ticket):
                    return try await self.auth.exchange(
                        server, ticket: ticket, verifier: request.verifier)
                case .refused(let code):
                    self.auth.singleSignOnRefused(server, code: code)
                    let body = try JSONEncoder().encode(["detail": code])
                    return ["status": 400, "body": String(decoding: body, as: UTF8.self)]
                case .invalid:
                    throw ErrorKind.other
                }
            } catch let kind as ErrorKind {
                return ["errorKind": kind.rawValue]
            }
        }
    }

    @MainActor
    private func openSignIn(_ url: URL, asksWho: Bool) async throws -> URL {
        guard let window = bridge?.viewController?.view.window else { throw ErrorKind.other }
        return try await SignInWindow(anchor: window).open(url, asksWho: asksWho)
    }

    /// Runs `work` for the call's server and sends its result to the page.
    private func answer(_ call: CAPPluginCall, _ work: @escaping (ServerAddress) async throws -> Answer) {
        Task {
            do {
                guard let server = ServerAddress(call.getString("serverUrl")) else { throw InvalidCall() }
                call.resolve(try await work(server))
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}

/// The page called a method wrongly.
private struct InvalidCall: LocalizedError {
    var errorDescription: String? { "Missing or invalid argument" }
}

private extension CAPPluginCall {
    func required(_ name: String) throws -> String {
        guard let value = getString(name) else { throw InvalidCall() }
        return value
    }
}
