package com.journiv.shell

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Duration
import java.time.Instant

/** Reads what Health Connect knows about one day. It never writes to it. */
class HealthData(private val context: Context) {
    class Range(val start: Instant, val end: Instant) {
        val filter get() = TimeRangeFilter.between(start, end)
    }

    /** `kind` is what the page has words for (healthData.ts). */
    class Item(val kind: String, val minutes: Long? = null, val count: Long? = null)

    private val client by lazy { HealthConnectClient.getOrCreate(context) }

    /** Part of Android from 14 on, and an app of its own before. */
    val isAvailable
        get() = HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE

    suspend fun allowed(): Set<String> =
        client.permissionController.getGrantedPermissions() intersect PERMISSIONS

    /** [night] is the time that sleep for this day may be in. Leaves out what
     *  isn't in [allowed]. */
    suspend fun items(day: Range, night: Range, allowed: Set<String>): List<Item> = buildList {
        if (EXERCISE in allowed) {
            val request = ReadRecordsRequest(ExerciseSessionRecord::class, day.filter)
            client.readRecords(request).records
                .filter { it.startTime >= day.start }
                .forEach {
                    val duration = Duration.between(it.startTime, it.endTime)
                    add(Item(kind(it.exerciseType), minutes = duration.toMinutes()))
                }
        }
        // Health Connect's sums count once what two apps recorded.
        if (SLEEP in allowed) {
            val total = SleepSessionRecord.SLEEP_DURATION_TOTAL
            val slept = client.aggregate(AggregateRequest(setOf(total), night.filter))[total]
            add(Item("sleep", minutes = slept?.toMinutes() ?: 0))
        }
        if (STEPS in allowed) {
            val total = StepsRecord.COUNT_TOTAL
            val steps = client.aggregate(AggregateRequest(setOf(total), day.filter))[total]
            add(Item("steps", count = steps ?: 0))
        }
    }.filter { (it.minutes ?: it.count ?: 0) > 0 }

    private fun kind(exercise: Int) = when (exercise) {
        ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "walking"
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "running"
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING,
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY -> "cycling"
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL,
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER -> "swimming"
        ExerciseSessionRecord.EXERCISE_TYPE_HIKING -> "hiking"
        ExerciseSessionRecord.EXERCISE_TYPE_YOGA -> "yoga"
        ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
        ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING -> "strength"
        else -> "workout"
    }

    companion object {
        private val EXERCISE = HealthPermission.getReadPermission(ExerciseSessionRecord::class)
        private val SLEEP = HealthPermission.getReadPermission(SleepSessionRecord::class)
        private val STEPS = HealthPermission.getReadPermission(StepsRecord::class)

        /** The same as in this plugin's manifest. */
        val PERMISSIONS = setOf(EXERCISE, SLEEP, STEPS)
    }
}
