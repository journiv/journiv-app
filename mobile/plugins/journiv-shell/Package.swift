// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "JournivShell",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "JournivShell", targets: ["JournivShellPlugin"]),
        // Also used by the share sheet, which must stay small: no Capacitor.
        .library(name: "JournivShareInbox", targets: ["JournivShareInbox"])
    ],
    dependencies: [
        // Created by `cap sync`, as for Capacitor's own plugins.
        .package(name: "capacitor-ios", path: "../../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(name: "JournivShareInbox", path: "ios/Sources/JournivShareInbox"),
        .target(
            name: "JournivShellPlugin",
            dependencies: [
                "JournivShareInbox",
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/JournivShellPlugin"),
        .testTarget(
            name: "JournivShellPluginTests",
            dependencies: ["JournivShellPlugin", "JournivShareInbox"],
            path: "ios/Tests/JournivShellPluginTests")
    ]
)
