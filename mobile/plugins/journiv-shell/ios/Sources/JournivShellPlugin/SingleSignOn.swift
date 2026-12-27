import AuthenticationServices
import CryptoKit
import Foundation

/// One single sign-on attempt: what is sent to the server, and what may come
/// back. Only this app knows the verifier, so a ticket that another app caught
/// is of no use to it.
struct SingleSignOnRequest {
    static let callbackScheme = "journiv"

    let verifier: String
    let state: String

    init() {
        verifier = Self.random(32)
        state = Self.random(24)
    }

    func loginURL(origin: ServerAddress) -> URL {
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        return origin.url(
            "/api/v1/auth/oidc/login?client=mobile&app_challenge=\(challenge)&app_state=\(state)")
    }

    enum Outcome: Equatable {
        case ticket(String)
        case refused(String)
        /// Not an answer to this attempt.
        case invalid
    }

    func outcome(of callback: URL) -> Outcome {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard callback.scheme == Self.callbackScheme, callback.host() == "oidc-finish",
              value("app_state") == state
        else { return .invalid }
        if let ticket = value("ticket"), !ticket.isEmpty { return .ticket(ticket) }
        return .refused(value("error") ?? "server_error")
    }

    private static func random(_ count: Int) -> String {
        var generator = SystemRandomNumberGenerator()
        return Data((0..<count).map { _ in UInt8.random(in: .min ... .max, using: &generator) }).base64URL
    }
}

private extension Data {
    var base64URL: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Shows the identity provider in the system's sign-in window.
@MainActor
final class SignInWindow: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let anchor: ASPresentationAnchor
    private var session: ASWebAuthenticationSession?
    private var waiting: CheckedContinuation<URL, Error>?

    init(anchor: ASPresentationAnchor) {
        self.anchor = anchor
    }

    /// The address the sign-in ended on. Throws `ErrorKind.cancelled` when the
    /// window was closed. With `asksWho` the window doesn't know who the phone's
    /// browser is signed in as.
    func open(_ url: URL, asksWho: Bool) async throws -> URL {
        defer { session = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: url, callbackURLScheme: SingleSignOnRequest.callbackScheme
            ) { callback, error in
                let cancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                let result: Result<URL, Error> = callback.map { .success($0) }
                    ?? .failure(cancelled ? ErrorKind.cancelled : ErrorKind.other)
                Task { @MainActor in self.finish(result) }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = asksWho
            self.session = session
            waiting = continuation
            if !session.start() { finish(.failure(ErrorKind.other)) }
        }
    }

    /// A session that can't start may or may not call its handler too, and only
    /// the first answer counts.
    private func finish(_ result: Result<URL, Error>) {
        waiting?.resume(with: result)
        waiting = nil
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor
    }
}
