import Foundation
import os

/// What the page gets back: the types in frontend/src/platform/nativePlugins.ts.
typealias Answer = [String: Any]

/// Signs in to Journiv servers and keeps each one's refresh token. The token
/// never leaves this class except to the server it belongs to; the contract is
/// docs/features/mobile-app.md in frontend/.
final class AuthService {
    private let client: ServerClient
    private let tokens: SecretStore
    /// Remembers which servers were signed out of, in case a token can't be
    /// deleted: the page's own note goes when iOS clears its storage.
    private let defaults: UserDefaults
    /// How many sign-ins have started, by server key.
    private let started = OSAllocatedUnfairLock(initialState: [String: Int]())
    /// How many sign-ins are under way, by server key.
    private let underWay = OSAllocatedUnfairLock(initialState: [String: Int]())

    init(
        client: ServerClient = ServerClient(),
        tokens: SecretStore = SecureStore(namespace: "refresh"),
        defaults: UserDefaults = .standard
    ) {
        self.client = client
        self.tokens = tokens
        self.defaults = defaults
    }

    /// `patience` is how long to wait for someone to answer iOS's question
    /// about the local network. Until then requests fail as if it was refused.
    func probe(_ server: ServerAddress, path: String, patience: Duration = .seconds(8)) async -> Answer {
        let deadline = ContinuousClock.now + patience
        while true {
            do {
                let answer = try await client.get(server.url(path))
                var result: Answer = ["status": answer.status, "body": answer.text]
                result["location"] = answer.location
                return result
            } catch ErrorKind.localNetwork where ContinuousClock.now < deadline {
                try? await Task.sleep(for: .milliseconds(500))
            } catch {
                return failure(error)
            }
        }
    }

    func login(_ server: ServerAddress, email: String, password: String) async throws -> Answer {
        try await signIn(server, "login", ["email": email, "password": password])
    }

    func changePassword(
        _ server: ServerAddress, accessToken: String, current: String, new: String
    ) async throws -> Answer {
        try await signIn(
            server, "change-password",
            ["current_password": current, "new_password": new],
            accessToken: accessToken)
    }

    func exchange(_ server: ServerAddress, ticket: String, verifier: String) async throws -> Answer {
        let answer = try await signIn(
            server, "oidc/exchange", ["ticket": ticket, "app_verifier": verifier])
        // The account became inactive after the provider's page.
        guard answer["status"] as? Int == 401 else { return answer }
        singleSignOnRefused(server, code: "account_inactive")
        return ["status": 401, "body": #"{"detail":"account_inactive"}"#]
    }

    func refresh(_ server: ServerAddress) async -> Answer {
        if defaults.bool(forKey: signedOutKey(server)) {
            try? await deleteSignedOutToken(server)
            return ["status": "unauthenticated"]
        }
        do {
            guard let token = try await storedToken(server) else {
                return ["status": "unauthenticated"]
            }
            let answer = try await client.post(
                server.url("/api/v1/auth/refresh"), ["refresh_token": token])
            if answer.status == 401 {
                // Unless a sign-in replaced it while this request was under way.
                let ended = try await tokens.delete(server.key, ifStill: token)
                return ["status": ended ? "unauthenticated" : "offline"]
            }
            guard answer.isSuccess, let accessToken = json(answer)?["access_token"] as? String else {
                return ["status": "offline"]
            }
            return ["status": "restored", "accessToken": accessToken]
        } catch {
            return ["status": "offline"]
        }
    }

    func clearSession(_ server: ServerAddress) async throws {
        let signIns = started.withLock { $0[server.key] }
        // Only the next sign-in takes this back. Doing so here, once the token is
        // gone, could undo a newer sign-out.
        defaults.set(true, forKey: signedOutKey(server))
        // The page doesn't wait for long, so someone may be signing in again by
        // now, and this may be their token.
        guard let token = try await storedToken(server) else { return }
        guard started.withLock({ $0[server.key] }) == signIns else {
            // If they aren't in yet, the page must try this again: only a sign-in
            // that succeeds replaces the old token.
            if defaults.bool(forKey: signedOutKey(server)) { throw CancellationError() }
            return
        }
        _ = try await tokens.delete(server.key, ifStill: token)
    }

    /// Finishes a `clearSession` that failed. The token read may be that of a
    /// new sign-in, which is then still under way or has removed the flag. Asked
    /// in that order, so that none can finish in between.
    private func deleteSignedOutToken(_ server: ServerAddress) async throws {
        guard let token = try await storedToken(server),
              underWay.withLock({ $0[server.key, default: 0] }) == 0,
              defaults.bool(forKey: signedOutKey(server))
        else { return }
        _ = try await tokens.delete(server.key, ifStill: token)
    }

    /// One that is there means someone has signed in, also in a version of the app
    /// that didn't note it for `asksWhoSignsIn`.
    private func storedToken(_ server: ServerAddress) async throws -> String? {
        let token = try await tokens.read(server.key)
        if token != nil { defaults.set(true, forKey: asksKey(server)) }
        return token
    }

    /// Whether single sign-on must ignore who the phone's browser is signed in
    /// as at the provider. The first sign-in in this app may use that. Later, or
    /// after a refusal, it would bring the same person back, with no way to
    /// choose another.
    func asksWhoSignsIn(_ server: ServerAddress) -> Bool {
        defaults.bool(forKey: asksKey(server))
    }

    /// `code` is the server's, from app/api/v1/endpoints/oidc.py.
    func singleSignOnRefused(_ server: ServerAddress, code: String) {
        // These two say nothing about the account.
        guard !["invalid_state", "server_error"].contains(code) else { return }
        defaults.set(true, forKey: asksKey(server))
    }

    private func asksKey(_ server: ServerAddress) -> String {
        "journiv.asksWhoSignsIn.\(server.key)"
    }

    private func signedOutKey(_ server: ServerAddress) -> String {
        "journiv.signedOut.\(server.key)"
    }

    /// Throws only when the token can't be stored. One that finishes after a
    /// newer one has started is `cancelled`: its token must not replace theirs.
    private func signIn(
        _ server: ServerAddress, _ endpoint: String, _ body: [String: String], accessToken: String? = nil
    ) async throws -> Answer {
        underWay.withLock { $0[server.key, default: 0] += 1 }
        defer { underWay.withLock { $0[server.key, default: 0] -= 1 } }
        let attempt = started.withLock { counts in
            counts[server.key, default: 0] += 1
            return counts[server.key]
        }
        let answer: ServerAnswer
        do {
            answer = try await client.post(
                server.url("/api/v1/auth/\(endpoint)"), body, accessToken: accessToken)
        } catch {
            return failure(error)
        }
        guard answer.isSuccess else { return ["status": answer.status, "body": answer.text] }
        guard let login = json(answer),
              let access = login["access_token"] as? String,
              let refresh = login["refresh_token"] as? String,
              let user = login["user"] as? [String: Any]
        else {
            // Without the body: it may hold a refresh token.
            return failure(ErrorKind.other)
        }
        guard started.withLock({ $0[server.key] }) == attempt else {
            return failure(ErrorKind.cancelled)
        }
        try await tokens.write(refresh, for: server.key)
        defaults.removeObject(forKey: signedOutKey(server))
        defaults.set(true, forKey: asksKey(server))
        return ["accessToken": access, "user": user]
    }

    private func json(_ answer: ServerAnswer) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: answer.body) as? [String: Any]
    }

    private func failure(_ error: Error) -> Answer {
        ["errorKind": (error as? ErrorKind ?? .other).rawValue]
    }
}

/// A server as the page names it: scheme, host, port and any sub-path.
struct ServerAddress {
    /// What its refresh token is stored under.
    let key: String

    init?(_ text: String?) {
        guard let text, let url = URL(string: text), let host = url.host(), !host.isEmpty,
              ["https", "http"].contains(url.scheme?.lowercased()),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              !text.hasSuffix("/")
        else { return nil }
        key = text
    }

    /// `path` starts with a slash and needs no escaping.
    func url(_ path: String) -> URL {
        URL(string: key + path)!
    }
}
