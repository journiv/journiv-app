import Foundation
import HealthKit

/// Reads what the Health app knows about one day. It never writes to it.
struct HealthData {
    struct Item: Equatable {
        /// What the page has words for (healthData.ts).
        let kind: String
        var minutes: Int?
        var count: Int?
    }

    private static let sleep = HKCategoryType(.sleepAnalysis)
    private static let mindfulness = HKCategoryType(.mindfulSession)
    private static let steps = HKQuantityType(.stepCount)
    private let store = HKHealthStore()

    /// Not in the app for AltStore and SideStore, which is signed without it. The
    /// text is missing there (mobile/scripts/release-ios.sh). Only from its
    /// Info.plist: the translations still have it.
    static var isAvailable: Bool {
        HKHealthStore.isHealthDataAvailable()
            && Bundle.main.infoDictionary?["NSHealthShareUsageDescription"] != nil
    }

    /// iOS asks once, and never tells an app that the answer was no: there is
    /// just nothing to read.
    func askForPermission() async throws {
        try await store.requestAuthorization(
            toShare: [], read: [Self.sleep, Self.mindfulness, Self.steps, .workoutType()]
        )
    }

    /// `night` is the time that sleep for this day may be in.
    func items(day: DateInterval, night: DateInterval) async throws -> [Item] {
        var items = try await workouts(day)
        let asleep = try await intervals(of: Self.sleep, in: night) {
            HKCategoryValueSleepAnalysis.allAsleepValues.map(\.rawValue).contains($0)
        }
        items.append(Item(kind: "sleep", minutes: Self.minutes(asleep, within: night)))
        items.append(Item(kind: "steps", count: try await stepCount(day)))
        let mindful = try await intervals(of: Self.mindfulness, in: day) { _ in true }
        items.append(Item(kind: "mindfulness", minutes: Self.minutes(mindful, within: day)))
        return items.filter { ($0.minutes ?? $0.count ?? 0) > 0 }
    }

    private func workouts(_ day: DateInterval) async throws -> [Item] {
        let started = HKQuery.predicateForSamples(
            withStart: day.start, end: day.end, options: .strictStartDate
        )
        return try await HKSampleQueryDescriptor(
            predicates: [.workout(started)], sortDescriptors: [SortDescriptor(\.startDate)]
        ).result(for: store).map {
            Item(kind: Self.kind($0.workoutActivityType), minutes: Self.minutes($0.duration))
        }
    }

    private func intervals(
        of type: HKCategoryType, in range: DateInterval, where isCounted: (Int) -> Bool
    ) async throws -> [DateInterval] {
        let predicate = HKQuery.predicateForSamples(withStart: range.start, end: range.end)
        return try await HKSampleQueryDescriptor(
            predicates: [.categorySample(type: type, predicate: predicate)], sortDescriptors: []
        ).result(for: store)
            .filter { isCounted($0.value) }
            .map { DateInterval(start: $0.startDate, end: $0.endDate) }
    }

    /// The phone and the watch count the same steps; HealthKit's sum counts them
    /// once.
    private func stepCount(_ day: DateInterval) async throws -> Int {
        let predicate = HKQuery.predicateForSamples(
            withStart: day.start, end: day.end, options: .strictStartDate
        )
        do {
            let sum = try await HKStatisticsQueryDescriptor(
                predicate: .quantitySample(type: Self.steps, predicate: predicate),
                options: .cumulativeSum
            ).result(for: store)?.sumQuantity()
            return Int(sum?.doubleValue(for: .count()) ?? 0)
        } catch let error as HKError where error.code == .errorNoData {
            return 0
        }
    }

    /// How long they cover together. Two apps often record the same night, so
    /// what overlaps counts once.
    static func minutes(_ intervals: [DateInterval], within range: DateInterval) -> Int {
        var total: TimeInterval = 0
        var coveredUntil = range.start
        for interval in intervals.sorted(by: { $0.start < $1.start }) {
            let start = max(interval.start, coveredUntil)
            let end = min(interval.end, range.end)
            guard end > start else { continue }
            total += end.timeIntervalSince(start)
            coveredUntil = end
        }
        return minutes(total)
    }

    private static func minutes(_ duration: TimeInterval) -> Int { Int((duration / 60).rounded()) }

    private static func kind(_ workout: HKWorkoutActivityType) -> String {
        switch workout {
        case .walking: "walking"
        case .running: "running"
        case .cycling: "cycling"
        case .swimming: "swimming"
        case .hiking: "hiking"
        case .yoga: "yoga"
        case .traditionalStrengthTraining, .functionalStrengthTraining: "strength"
        default: "workout"
        }
    }
}
