import Foundation
import Security
import UIKit

/// Small secrets by key.
protocol SecretStore: Sendable {
    func read(_ key: String) async throws -> String?
    func write(_ value: String, for key: String) async throws
    func delete(_ key: String) async throws
}

struct KeychainError: Error, LocalizedError {
    let status: OSStatus
    var errorDescription: String? {
        "Keychain: \(SecCopyErrorMessageString(status, nil) as String? ?? "error") (\(status))"
    }
}

/// Secrets in this phone's Keychain. They stay on this device: they are in no
/// backup that another phone could restore. Each use has its own `namespace`.
struct SecureStore: SecretStore {
    let namespace: String

    private func query(_ key: String) -> [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "journiv.\(namespace)",
            kSecAttrAccount: key
        ]
    }

    func read(_ key: String) async throws -> String? {
        await Self.removeSecretsOfEarlierInstall()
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
        await Self.removeSecretsOfEarlierInstall()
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

    func delete(_ key: String) async throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
    }

    /// The Keychain outlives the app: without this, whoever installs it again
    /// is signed in as before. Covers every namespace.
    @MainActor
    private static func removeSecretsOfEarlierInstall() {
        let marker = "journiv.installed"
        guard !UserDefaults.standard.bool(forKey: marker),
              // While the phone is locked the marker can look missing.
              UIApplication.shared.isProtectedDataAvailable
        else { return }
        let status = SecItemDelete([kSecClass: kSecClassGenericPassword] as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            UserDefaults.standard.set(true, forKey: marker)
        }
    }
}
