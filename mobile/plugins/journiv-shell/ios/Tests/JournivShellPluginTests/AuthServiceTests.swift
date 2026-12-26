import XCTest
@testable import JournivShellPlugin

/// Answers requests in place of a server and records them.
private final class FakeServer: URLProtocol {
    struct Request {
        let url: String
        let headers: [String: String]
        let body: [String: String]
    }
    enum Reply {
        case http(Int, String, [String: String] = [:])
        case fails(URLError)
    }

    nonisolated(unsafe) static var requests: [Request] = []
    nonisolated(unsafe) static var reply: (Request) -> Reply = { _ in .http(500, "") }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        var data = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 {
                data.append(contentsOf: buffer[..<count])
            }
        }
        let seen = Request(
            url: request.url!.absoluteString,
            headers: request.allHTTPHeaderFields ?? [:],
            body: (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:])
        Self.requests.append(seen)
        // Not on this thread, which every request shares: a reply may wait for
        // another request.
        DispatchQueue.global().async { self.send(Self.reply(seen)) }
    }

    private func send(_ reply: Reply) {
        switch reply {
        case .fails(let error):
            client?.urlProtocol(self, didFailWithError: error)
        case .http(let status, let body, let headers):
            let response = HTTPURLResponse(
                url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}

private actor MemoryStore: SecretStore {
    struct Full: Error {}
    var values: [String: String]
    let writable: Bool
    var deletable = true
    /// Runs once a token is stored, before the one who stored it goes on.
    var afterWrite: (@Sendable () async -> Void)?
    /// The same for a token that was deleted because it hadn't changed.
    var afterDelete: (@Sendable () async -> Void)?
    /// The same for a read: once before the store is asked, once after.
    var aroundRead: (@Sendable (_ isAsked: Bool) async -> Void)?

    init(_ values: [String: String] = [:], writable: Bool = true) {
        self.values = values
        self.writable = writable
    }
    func setDeletable(_ deletable: Bool) { self.deletable = deletable }
    func setAfterWrite(_ run: @escaping @Sendable () async -> Void) { afterWrite = run }
    func setAfterDelete(_ run: @escaping @Sendable () async -> Void) { afterDelete = run }
    func setAroundRead(_ run: (@Sendable (_ isAsked: Bool) async -> Void)?) { aroundRead = run }
    func read(_ key: String) async -> String? {
        await aroundRead?(false)
        let value = values[key]
        await aroundRead?(true)
        return value
    }
    func write(_ value: String, for key: String) async throws {
        guard writable else { throw Full() }
        values[key] = value
        await afterWrite?()
    }
    func delete(_ key: String, ifStill value: String) async throws -> Bool {
        guard deletable else { throw Full() }
        guard values[key] == value else { return false }
        values[key] = nil
        await afterDelete?()
        return true
    }
}

final class AuthServiceTests: XCTestCase {
    private let home = ServerAddress("https://journal.example.com/notes")!
    private let other = ServerAddress("https://other.example.com")!
    private let signedIn = """
        {"access_token":"access","refresh_token":"secret","token_type":"bearer","user":{"id":"user-1"}}
        """

    override func setUp() {
        FakeServer.requests = []
        FakeServer.reply = { _ in .http(500, "") }
        defaults.removePersistentDomain(forName: "AuthServiceTests")
    }

    private let defaults = UserDefaults(suiteName: "AuthServiceTests")!

    private func service(_ store: MemoryStore = MemoryStore()) -> AuthService {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakeServer.self]
        return AuthService(
            client: ServerClient(appVersion: "1.2.3", configuration: configuration), tokens: store,
            defaults: defaults)
    }

    func testSignInKeepsTheRefreshTokenFromThePage() async throws {
        let store = MemoryStore()
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        let answer = try await service(store).login(home, email: "a@example.com", password: "pw")

        XCTAssertEqual(answer["accessToken"] as? String, "access")
        XCTAssertEqual((answer["user"] as? [String: Any])?["id"] as? String, "user-1")
        XCTAssertFalse("\(answer)".contains("secret"))
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "secret"])

        let request = try XCTUnwrap(FakeServer.requests.first)
        XCTAssertEqual(request.url, "https://journal.example.com/notes/api/v1/auth/login")
        XCTAssertEqual(request.body, ["email": "a@example.com", "password": "pw"])
        XCTAssertEqual(request.headers["X-Journiv-Client"], "mobile")
        XCTAssertEqual(request.headers["X-Journiv-App-Version"], "1.2.3")
        XCTAssertNil(request.headers["Cookie"])
    }

    func testARefusalCarriesTheServersAnswer() async throws {
        FakeServer.reply = { _ in .http(401, #"{"detail":"Incorrect"}"#) }
        let answer = try await service().login(home, email: "a", password: "b")
        XCTAssertEqual(answer["status"] as? Int, 401)
        XCTAssertEqual(answer["body"] as? String, #"{"detail":"Incorrect"}"#)
    }

    func testAnUnexpectedSuccessNeverReachesThePage() async throws {
        FakeServer.reply = { _ in .http(200, #"{"refresh_token":"secret"}"#) }
        let answer = try await service().login(home, email: "a", password: "b")
        XCTAssertEqual(answer as? [String: String], ["errorKind": "other"])
    }

    func testAPasswordIsNotSentOnToWhereARedirectPoints() async throws {
        FakeServer.reply = { _ in .http(307, "", ["Location": "https://evil.example.com/"]) }
        let answer = try await service().login(home, email: "a", password: "b")
        XCTAssertEqual(answer["status"] as? Int, 307)
        XCTAssertEqual(FakeServer.requests.count, 1)
    }

    func testSignInFailsWhenTheTokenCantBeStored() async {
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        do {
            _ = try await service(MemoryStore(writable: false)).login(home, email: "a", password: "b")
            XCTFail("Expected an error")
        } catch {}
    }

    func testChangingThePasswordReplacesTheToken() async throws {
        let store = MemoryStore([home.key: "old"])
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        _ = try await service(store).changePassword(home, accessToken: "abc", current: "1", new: "2")
        let request = try XCTUnwrap(FakeServer.requests.first)
        XCTAssertEqual(request.headers["Authorization"], "Bearer abc")
        XCTAssertEqual(request.body, ["current_password": "1", "new_password": "2"])
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "secret"])
    }

    func testASignInThatFinishesLateDoesntReplaceANewerOne() async throws {
        let store = MemoryStore()
        let auth = service(store)
        let signedIn = { (token: String) in
            FakeServer.Reply.http(200, """
                {"access_token":"access","refresh_token":"\(token)","user":{"id":"user-1"}}
                """)
        }
        FakeServer.reply = { [home] request in
            guard request.body["email"] == "old@example.com" else { return signedIn("new") }
            // The newer one starts and finishes while this one waits.
            let done = DispatchSemaphore(value: 0)
            Task.detached {
                _ = try? await auth.login(home, email: "new@example.com", password: "pw")
                done.signal()
            }
            XCTAssertEqual(done.wait(timeout: .now() + 10), .success)
            return signedIn("old")
        }
        let late = try await auth.login(home, email: "old@example.com", password: "pw")
        XCTAssertEqual(late as? [String: String], ["errorKind": "cancelled"])
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "new"])
    }

    func testASessionThatCouldntBeDeletedIsNeverUsedAgain() async throws {
        let store = MemoryStore([home.key: "secret"])
        await store.setDeletable(false)
        do {
            try await service(store).clearSession(home)
            XCTFail("Expected an error")
        } catch {}

        // Another service, as after a restart that lost the page's storage.
        let answer = await service(store).refresh(home)
        XCTAssertEqual(answer as? [String: String], ["status": "unauthenticated"])
        XCTAssertEqual(FakeServer.requests.count, 0)

        await store.setDeletable(true)
        _ = await service(store).refresh(home)
        let left = await store.values
        XCTAssertEqual(left, [:])
    }

    func testSigningInAgainAfterAFailedSignOutKeepsTheNewSession() async throws {
        let store = MemoryStore([home.key: "old"])
        await store.setDeletable(false)
        try? await service(store).clearSession(home)
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        _ = try await service(store).login(home, email: "a", password: "b")

        FakeServer.reply = { _ in .http(200, #"{"access_token":"fresh"}"#) }
        let answer = await service(store).refresh(home)
        XCTAssertEqual(answer as? [String: String], ["status": "restored", "accessToken": "fresh"])
        XCTAssertEqual(FakeServer.requests.last?.body, ["refresh_token": "secret"])
    }

    func testCleaningUpAfterASignOutLeavesTheTokenOfANewSignIn() async throws {
        let store = MemoryStore([home.key: "old"])
        await store.setDeletable(false)
        let auth = service(store)
        try? await auth.clearSession(home)
        await store.setDeletable(true)

        await store.setAfterWrite { [home] in _ = await auth.refresh(home) }
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        _ = try await auth.login(home, email: "a", password: "b")
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "secret"])
    }

    func testASlowSignOutLeavesTheTokenOfANewSignIn() async throws {
        for afterTheRead in [false, true] {
            let store = MemoryStore([home.key: "old"])
            let auth = service(store)
            FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
            await store.setAroundRead { [home] isAsked in
                guard isAsked == afterTheRead else { return }
                await store.setAroundRead(nil)
                _ = try? await auth.login(home, email: "a", password: "b")
            }
            try await auth.clearSession(home)

            let stored = await store.values
            XCTAssertEqual(stored, [home.key: "secret"])
            FakeServer.reply = { _ in .http(200, #"{"access_token":"fresh"}"#) }
            let answer = await auth.refresh(home)
            XCTAssertEqual(answer["status"] as? String, "restored")
        }
    }

    func testASignOutDuringASignInKeepsItsTokenAndIsNotReportedAsDone() async throws {
        let store = MemoryStore([home.key: "old"])
        let auth = service(store)
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        await store.setAfterWrite { [home] in
            do {
                try await auth.clearSession(home)
                XCTFail("Expected an error")
            } catch {}
        }
        _ = try await auth.login(home, email: "a", password: "b")
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "secret"])
    }

    func testASignInThatFailsDuringASignOutDoesntKeepTheOldToken() async throws {
        let store = MemoryStore([home.key: "old"])
        let auth = service(store)
        FakeServer.reply = { _ in .http(401, "") }
        await store.setAroundRead { [home] _ in
            await store.setAroundRead(nil)
            _ = try? await auth.login(home, email: "a", password: "wrong")
        }
        try await auth.clearSession(home)
        let left = await store.values
        XCTAssertEqual(left, [:])
    }

    func testAFinishedSignInDoesntStopTheCleanUpAfterASignOut() async throws {
        let store = MemoryStore()
        let auth = service(store)
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }
        _ = try await auth.login(home, email: "a", password: "b")
        await store.setDeletable(false)
        try? await auth.clearSession(home)
        FakeServer.reply = { _ in .http(401, "") }
        _ = try await auth.login(home, email: "a", password: "wrong")

        await store.setDeletable(true)
        _ = await auth.refresh(home)
        let left = await store.values
        XCTAssertEqual(left, [:])
    }

    func testALateCleanUpDoesntForgetANewerSignOut() async throws {
        let store = MemoryStore([home.key: "old"])
        await store.setDeletable(false)
        let auth = service(store)
        try? await auth.clearSession(home)
        await store.setDeletable(true)
        FakeServer.reply = { [signedIn] _ in .http(200, signedIn) }

        // Someone signs in and out again before the clean-up goes on.
        await store.setAfterDelete { [home] in
            _ = try? await auth.login(home, email: "a", password: "b")
            await store.setDeletable(false)
            try? await auth.clearSession(home)
        }
        _ = await auth.refresh(home)

        FakeServer.requests = []
        let answer = await service(store).refresh(home)
        XCTAssertEqual(answer as? [String: String], ["status": "unauthenticated"])
        XCTAssertEqual(FakeServer.requests.count, 0)
    }

    func testOnlyTheFirstSignInMayUseTheBrowsersSession() async throws {
        let auth = service()
        // The page does this for every server someone chooses.
        try await auth.clearSession(home)
        XCTAssertFalse(auth.asksWhoSignsIn(home))

        FakeServer.reply = { _ in .http(200, self.signedIn) }
        _ = try await auth.exchange(home, ticket: "t1", verifier: "v1")
        try await auth.clearSession(home)
        XCTAssertTrue(service().asksWhoSignsIn(home))
        XCTAssertFalse(auth.asksWhoSignsIn(other))
    }

    func testARefusedAccountIsNotTriedAgain() {
        let auth = service()
        for code in ["invalid_state", "server_error"] {
            auth.singleSignOnRefused(home, code: code)
            XCTAssertFalse(auth.asksWhoSignsIn(home), code)
        }
        auth.singleSignOnRefused(home, code: "email_not_verified")
        XCTAssertTrue(service().asksWhoSignsIn(home))
        XCTAssertFalse(auth.asksWhoSignsIn(other))
    }

    func testAnAccountRefusedOnlyWithItsTicketIsNotTriedAgain() async throws {
        let auth = service()
        FakeServer.reply = { _ in .http(400, #"{"detail":"Invalid or expired ticket"}"#) }
        _ = try await auth.exchange(home, ticket: "t1", verifier: "v1")
        XCTAssertFalse(auth.asksWhoSignsIn(home))

        // Not from Journiv, but from something in front of it.
        for body in ["Sign in to the proxy", #"{"detail":"No","message":"User account is inactive"}"#] {
            FakeServer.reply = { _ in .http(401, body) }
            let other = try await auth.exchange(home, ticket: "t1", verifier: "v1")
            XCTAssertEqual(other["body"] as? String, body)
            XCTAssertFalse(auth.asksWhoSignsIn(home))
        }

        FakeServer.reply = { _ in .http(401, #"{"detail":"User account is inactive"}"#) }
        let answer = try await auth.exchange(home, ticket: "t2", verifier: "v2")
        XCTAssertEqual(answer["status"] as? Int, 401)
        XCTAssertEqual(answer["body"] as? String, #"{"detail":"account_inactive"}"#)
        XCTAssertTrue(auth.asksWhoSignsIn(home))
    }

    func testASessionFromAnOlderAppCountsAsASignIn() async throws {
        let auth = service(MemoryStore([home.key: "token"]))
        FakeServer.reply = { _ in .fails(URLError(.timedOut)) }
        _ = await auth.refresh(home)
        _ = await auth.refresh(other)
        try await auth.clearSession(home)
        XCTAssertTrue(auth.asksWhoSignsIn(home))
        XCTAssertFalse(auth.asksWhoSignsIn(other))
    }

    func testSigningOutOfASessionFromAnOlderAppCountsToo() async throws {
        let direct = service(MemoryStore([home.key: "token"]))
        try await direct.clearSession(home)
        XCTAssertTrue(direct.asksWhoSignsIn(home))

        // A sign-out that failed in the older app and is finished in this one.
        let store = MemoryStore([other.key: "token"])
        defaults.set(true, forKey: "journiv.signedOut.\(other.key)")
        let later = service(store)
        XCTAssertFalse(later.asksWhoSignsIn(other))
        _ = await later.refresh(other)
        let left = await store.read(other.key)
        XCTAssertNil(left)
        XCTAssertTrue(later.asksWhoSignsIn(other))
    }

    func testRefreshSendsATokenOnlyToItsOwnServer() async {
        let store = MemoryStore([home.key: "home-token"])
        FakeServer.reply = { _ in .http(200, #"{"access_token":"fresh"}"#) }
        let unknown = await service(store).refresh(other)
        XCTAssertEqual(unknown as? [String: String], ["status": "unauthenticated"])
        XCTAssertTrue(FakeServer.requests.isEmpty)

        let restored = await service(store).refresh(home)
        XCTAssertEqual(restored as? [String: String], ["status": "restored", "accessToken": "fresh"])
        XCTAssertEqual(FakeServer.requests.first?.body, ["refresh_token": "home-token"])
    }

    func testOnlyA401EndsTheSession() async {
        let store = MemoryStore([home.key: "token"])
        for reply: FakeServer.Reply in [
            .http(500, ""), .http(403, ""), .http(302, ""), .http(200, "<html>"),
            .fails(URLError(.timedOut))
        ] {
            FakeServer.reply = { _ in reply }
            let answer = await service(store).refresh(home)
            XCTAssertEqual(answer as? [String: String], ["status": "offline"])
        }
        var stored = await store.values
        XCTAssertEqual(stored, [home.key: "token"])

        FakeServer.reply = { _ in .http(401, "") }
        let answer = await service(store).refresh(home)
        XCTAssertEqual(answer as? [String: String], ["status": "unauthenticated"])
        stored = await store.values
        XCTAssertEqual(stored, [:])
    }

    func testAnOldRefreshDoesntEndANewSession() async {
        let store = MemoryStore([home.key: "old"])
        FakeServer.reply = { [home] _ in
            let done = DispatchSemaphore(value: 0)
            Task.detached {
                try? await store.write("new", for: home.key)
                done.signal()
            }
            done.wait()
            return .http(401, "")
        }
        let answer = await service(store).refresh(home)
        XCTAssertEqual(answer as? [String: String], ["status": "offline"])
        let stored = await store.values
        XCTAssertEqual(stored, [home.key: "new"])
    }

    func testProbeReportsRedirectsAndRefusals() async {
        FakeServer.reply = { _ in .http(301, "", ["Location": "https://new.example.com/"]) }
        let moved = await service().probe(home, path: "/api/v1/health")
        XCTAssertEqual(moved["status"] as? Int, 301)
        XCTAssertEqual(moved["location"] as? String, "https://new.example.com/")
        XCTAssertEqual(FakeServer.requests.count, 1)
    }

    func testProbeStopsReadingAnEndlessAnswer() async throws {
        FakeServer.reply = { _ in .http(200, String(repeating: "x", count: 3_000_000)) }
        let answer = await service().probe(home, path: "/api/v1/health")
        XCTAssertEqual((answer["body"] as? String)?.count, ServerClient.maxBodyBytes)
    }

    func testProbeWaitsForTheLocalNetworkQuestion() async {
        let prohibited = URLError(.notConnectedToInternet, userInfo: [
            "_NSURLErrorNWPathKey": "unsatisfied (Local network prohibited), interface: en0"
        ])
        FakeServer.reply = { _ in
            FakeServer.requests.count < 3 ? .fails(prohibited) : .http(200, "{}")
        }
        let allowed = await service().probe(home, path: "/api/v1/health")
        XCTAssertEqual(allowed["status"] as? Int, 200)

        FakeServer.reply = { _ in .fails(prohibited) }
        let refused = await service().probe(home, path: "/api/v1/health", patience: .zero)
        XCTAssertEqual(refused as? [String: String], ["errorKind": "localNetwork"])
    }

    func testErrorKinds() {
        let expected: [(URLError.Code, ErrorKind)] = [
            (.notConnectedToInternet, .offline), (.cannotFindHost, .dns),
            (.cannotConnectToHost, .refused), (.timedOut, .timeout),
            (.serverCertificateUntrusted, .tls), (.badServerResponse, .other)
        ]
        for (code, kind) in expected { XCTAssertEqual(ErrorKind(URLError(code)), kind) }
    }

    func testServerAddresses() {
        for good in ["https://a.example.com", "http://192.168.1.5:8000", "http://[::1]:8000/sub"] {
            XCTAssertEqual(ServerAddress(good)?.key, good)
        }
        for bad in [nil, "", "journal", "file:///etc", "https://a.example.com/", "https://u:p@a.example.com",
                    "https://a.example.com?x=1", "https://"] {
            XCTAssertNil(ServerAddress(bad), bad ?? "nil")
        }
    }
}

final class SingleSignOnTests: XCTestCase {
    private func callback(_ query: String) -> URL { URL(string: "journiv://oidc-finish?\(query)")! }

    func testSendsAChallengeButNotTheVerifier() throws {
        let request = SingleSignOnRequest()
        let url = request.loginURL(origin: ServerAddress("https://sso.example.com")!)
        let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        let query = Dictionary(uniqueKeysWithValues: parts.queryItems!.map { ($0.name, $0.value!) })
        XCTAssertEqual(parts.path, "/api/v1/auth/oidc/login")
        XCTAssertEqual(query["client"], "mobile")
        XCTAssertEqual(query["app_state"], request.state)
        // The server's own rules (app/api/v1/endpoints/oidc.py).
        XCTAssertNotNil(query["app_challenge"]?.wholeMatch(of: #/[A-Za-z0-9_-]{43}/#))
        XCTAssertNotNil(request.verifier.wholeMatch(of: #/[A-Za-z0-9_-]{43}/#))
        XCTAssertNotNil(request.state.wholeMatch(of: #/[A-Za-z0-9_-]{32}/#))
        XCTAssertFalse(url.absoluteString.contains(request.verifier))
        XCTAssertNotEqual(SingleSignOnRequest().verifier, request.verifier)
    }

    func testAcceptsOnlyItsOwnAnswer() {
        let request = SingleSignOnRequest()
        XCTAssertEqual(request.outcome(of: callback("ticket=t1&app_state=\(request.state)")), .ticket("t1"))
        XCTAssertEqual(
            request.outcome(of: callback("error=account_inactive&app_state=\(request.state)")),
            .refused("account_inactive"))
        XCTAssertEqual(request.outcome(of: callback("ticket=t1&app_state=someone-elses")), .invalid)
        XCTAssertEqual(request.outcome(of: callback("ticket=t1")), .invalid)
        XCTAssertEqual(
            request.outcome(of: URL(string: "journiv://elsewhere?ticket=t1&app_state=\(request.state)")!),
            .invalid)
    }
}
