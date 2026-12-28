import LocalAuthentication

/// Asks who is holding the phone before it shows the journal: Face ID, Touch ID
/// or the phone's passcode. It covers the screen and encrypts nothing. The app
/// draws the cover (SceneDelegate.swift).
@MainActor
public final class AppLock: ObservableObject {
    public static let shared = AppLock()

    private static let key = "JournivAppLock"

    @Published public private(set) var isLocked: Bool {
        didSet { onChange?() }
    }
    /// iOS counts the app as inactive while it asks.
    public private(set) var isAsking = false
    public var onChange: (() -> Void)?
    var onUnlock: (() -> Void)?

    private var hasAskedByItself = false
    private let settings: UserDefaults
    private let hasPasscode: () -> Bool
    private let ask: (_ reason: String) async -> Bool

    init(
        settings: UserDefaults = .standard,
        hasPasscode: @escaping () -> Bool = AppLock.phoneHasPasscode,
        ask: @escaping (String) async -> Bool = AppLock.askForOwner
    ) {
        self.settings = settings
        self.hasPasscode = hasPasscode
        self.ask = ask
        isLocked = settings.bool(forKey: Self.key)
    }

    public var isEnabled: Bool { settings.bool(forKey: Self.key) }

    /// Without a passcode the phone has nothing to ask for.
    var isAvailable: Bool { hasPasscode() }

    /// Someone who was handed the open app can't change it either.
    func setEnabled(_ enabled: Bool) async {
        guard enabled != isEnabled, isAvailable,
              await answer(to: String(localized: "Change app lock", bundle: .main))
        else { return }
        settings.set(enabled, forKey: Self.key)
        if !enabled { isLocked = false }
    }

    /// The app was left.
    public func lock() {
        hasAskedByItself = false
        if isEnabled { isLocked = true }
    }

    /// The app is in front. Asks once: the answer brings the app to the front
    /// again, and someone who cancelled has the button.
    public func appeared() async {
        guard isLocked, !hasAskedByItself else { return }
        hasAskedByItself = true
        await unlock()
    }

    public func unlock() async {
        guard isLocked else { return }
        // Removing the passcode took the passcode. Staying locked would keep
        // people from writing that was never sent.
        if isAvailable {
            guard await answer(to: String(localized: "Unlock Journiv", bundle: .main)) else { return }
        }
        isLocked = false
        onUnlock?()
    }

    private func answer(to reason: String) async -> Bool {
        guard !isAsking else { return false }
        isAsking = true
        defer { isAsking = false }
        return await ask(reason)
    }

    nonisolated private static func phoneHasPasscode() -> Bool {
        var error: NSError?
        let canAsk = LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
        return canAsk || (error as? LAError)?.code != .passcodeNotSet
    }

    nonisolated private static func askForOwner(_ reason: String) async -> Bool {
        do {
            return try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch {
            return false
        }
    }
}
