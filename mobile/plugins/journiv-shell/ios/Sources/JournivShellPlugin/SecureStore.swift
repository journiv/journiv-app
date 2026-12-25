import Foundation
import Security
import UIKit

/// Small secrets by key.
protocol SecretStore: Sendable {
    func read(_ key: String) async throws -> String?
    func write(_ value: String, for key: String) async throws
    func delete(_ key: String) async throws
    /// Deletes the secret only if it is still `value`, with nothing written in
    /// between. Returns whether it was.
    func delete(_ key: String, ifStill value: String) async throws -> Bool
}

struct KeychainError: Error, LocalizedError {
    let status: OSStatus
    var errorDescription: String? {
        "Keychain: \(SecCopyErrorMessageString(status, nil) as String? ?? "error") (\(status))"
    }
}

/// Secrets in this phone's Keychain. They stay on this device: they are in no
/// backup that another phone could restore. Each use has its own `namespace`.
actor SecureStore: SecretStore {
    private let namespace: String

    init(namespace: String) {
        self.namespace = namespace
    }

    private func query(_ key: String) -> [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "journiv.\(namespace)",
            kSecAttrAccount: key
        ]
    }

    func read(_ key: String) async throws -> String? {
        try await Self.removeSecretsOfEarlierInstall()
        return try stored(key)
    }

    private func stored(_ key: String) throws -> String? {
        var search = query(key)
        search[kSecReturnData] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw KeychainError(status: status)
        }
        return String(data: data, encoding: .utf8)
    }

    func write(_ value: String, for key: String) async throws {
        try await Self.removeSecretsOfEarlierInstall()
        let content: [CFString: Any] = [
            kSecValueData: Data(value.utf8),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(query(key) as CFDictionary, content as CFDictionary)
        if status == errSecItemNotFound {
            let item = query(key).merging(content) { _, new in new }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func delete(_ key: String, ifStill value: String) throws -> Bool {
        guard try stored(key) == value else { return false }
        try delete(key)
        return true
    }

    func delete(_ key: String) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
    }

    /// The Keychain outlives the app: without this, whoever installs it again
    /// is signed in as before. Covers every namespace. Throws when it couldn't
    /// be done, because until then no secret can be trusted or kept.
    @MainActor
    private static func removeSecretsOfEarlierInstall() throws {
        let marker = "journiv.installed"
        if UserDefaults.standard.bool(forKey: marker) { return }
        // While the phone is locked the marker can look missing.
        guard UIApplication.shared.isProtectedDataAvailable else {
            throw KeychainError(status: errSecInteractionNotAllowed)
        }
        let status = SecItemDelete([kSecClass: kSecClassGenericPassword] as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
        UserDefaults.standard.set(true, forKey: marker)
    }
}
