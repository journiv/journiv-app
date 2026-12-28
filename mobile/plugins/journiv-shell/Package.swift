// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "JournivShell",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "JournivShell", targets: ["JournivShellPlugin"]),
        // Also used by the share sheet, which must stay small: no Capacitor.
        .library(name: "JournivShareInbox", targets: ["JournivShareInbox"]),
        // Also used by the widgets, which must stay small as well.
        .library(name: "JournivLaunch", targets: ["JournivLaunch"])
    ],
    dependencies: [
        // Created by `cap sync`, as for Capacitor's own plugins.
        .package(name: "capacitor-ios", path: "../../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(name: "JournivShareInbox", path: "ios/Sources/JournivShareInbox"),
        .target(name: "JournivLaunch", path: "ios/Sources/JournivLaunch"),
        .target(
            name: "JournivShellPlugin",
            dependencies: [
                "JournivLaunch",
                "JournivShareInbox",
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/JournivShellPlugin"),
        .testTarget(
            name: "JournivShellPluginTests",
            dependencies: ["JournivShellPlugin", "JournivShareInbox", "JournivLaunch"],
            path: "ios/Tests/JournivShellPluginTests")
    ]
)
