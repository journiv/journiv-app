// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "JournivShell",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "JournivShell", targets: ["JournivShellPlugin"])
    ],
    dependencies: [
        // Created by `cap sync`, as for Capacitor's own plugins.
        .package(name: "capacitor-ios", path: "../../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "JournivShellPlugin",
            dependencies: [.product(name: "Capacitor", package: "capacitor-ios")],
            path: "ios/Sources/JournivShellPlugin"),
        .testTarget(
            name: "JournivShellPluginTests",
            dependencies: ["JournivShellPlugin"],
            path: "ios/Tests/JournivShellPluginTests")
    ]
)
