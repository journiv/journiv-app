import Foundation

/// Why a request got no answer: `NativeErrorKind` in
/// frontend/src/platform/nativePlugins.ts.
enum ErrorKind: String, Error {
    case offline, dns, refused, timeout, tls, localNetwork, cancelled, other

    init(_ error: Error) {
        guard let error = error as? URLError else {
            self = .other
            return
        }
        switch error.code {
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff, .callIsActive:
            // iOS reports a refused "Local Network" permission as being
            // offline. Only the description of the network path tells.
            let path = error.userInfo["_NSURLErrorNWPathKey"].map { "\($0)" } ?? ""
            self = path.localizedCaseInsensitiveContains("local network prohibited")
                ? .localNetwork : .offline
        case .cannotFindHost, .dnsLookupFailed:
            self = .dns
        case .cannotConnectToHost:
            self = .refused
        case .timedOut:
            self = .timeout
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
             .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
             .clientCertificateRejected, .clientCertificateRequired:
            self = .tls
        default:
            self = .other
        }
    }
}

struct ServerAnswer {
    let status: Int
    let body: Data
    let location: String?

    var text: String { String(decoding: body, as: UTF8.self) }
    var isSuccess: Bool { (200..<300).contains(status) }
}

/// Sends requests to a Journiv server: no cookies, no cache, no redirects. A
/// redirect could carry a password or token to another server.
struct ServerClient {
    /// Longer than any answer to these requests, and what someone may type can
    /// lead anywhere, such as to an endless stream.
    static let maxBodyBytes = 1_000_000

    private let session: URLSession
    private let appVersion: String

    init(
        appVersion: String = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "",
        configuration: URLSessionConfiguration = .ephemeral
    ) {
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 30
        self.session = URLSession(
            configuration: configuration, delegate: RedirectRefuser(), delegateQueue: nil)
        self.appVersion = appVersion
    }

    func get(_ url: URL) async throws -> ServerAnswer {
        try await send(URLRequest(url: url))
    }

    func post(_ url: URL, _ body: [String: String], accessToken: String? = nil) async throws -> ServerAnswer {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let accessToken {
            request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        }
        return try await send(request)
    }

    private func send(_ request: URLRequest) async throws -> ServerAnswer {
        var request = request
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("mobile", forHTTPHeaderField: "X-Journiv-Client")
        request.setValue(appVersion, forHTTPHeaderField: "X-Journiv-App-Version")
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let response = response as? HTTPURLResponse else { throw ErrorKind.other }
            var body = Data()
            for try await byte in bytes {
                body.append(byte)
                if body.count >= Self.maxBodyBytes {
                    bytes.task.cancel()
                    break
                }
            }
            return ServerAnswer(
                status: response.statusCode,
                body: body,
                location: response.value(forHTTPHeaderField: "Location"))
        } catch let kind as ErrorKind {
            throw kind
        } catch {
            throw ErrorKind(error)
        }
    }
}

private final class RedirectRefuser: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
