package com.journiv.shell

import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.PermissionController
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray

/** The page's way to [HealthData]. */
@CapacitorPlugin(name = "JournivHealth")
class JournivHealthPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val health by lazy { HealthData(context) }
    private lateinit var askForPermission: ActivityResultLauncher<Set<String>>

    /** Waits for the answer to Health Connect's question. */
    private var waiting: PluginCall? = null

    override fun load() {
        askForPermission = bridge.registerForActivityResult(
            PermissionController.createRequestPermissionResultContract(),
        ) {
            val call = waiting ?: return@registerForActivityResult
            waiting = null
            answer(call) { read(call, health.allowed()) }
        }
    }

    override fun handleOnDestroy() = scope.cancel()

    @PluginMethod
    fun isAvailable(call: PluginCall) =
        call.resolve(JSObject().put("available", health.isAvailable))

    @PluginMethod
    fun getDay(call: PluginCall) = answer(call) {
        val allowed = health.allowed()
        if (allowed.isNotEmpty()) return@answer read(call, allowed)
        waiting?.reject("Asked again")
        waiting = call
        askForPermission.launch(HealthData.PERMISSIONS)
    }

    private suspend fun read(call: PluginCall, allowed: Set<String>) {
        // Android stops asking after two refusals, so the page says what to do.
        if (allowed.isEmpty()) return call.resolve(JSObject().put("status", "notAllowed"))
        val items = health.items(
            day = range(call, "start", "end"),
            night = range(call, "nightStart", "nightEnd"),
            allowed,
        ).map { item ->
            JSObject().put("kind", item.kind).apply {
                item.minutes?.let { put("minutes", it) }
                item.count?.let { put("count", it) }
            }
        }
        call.resolve(JSObject().put("status", "done").put("items", JSONArray(items)))
    }

    private fun range(call: PluginCall, start: String, end: String) = HealthData.Range(
        Instant.ofEpochMilli(call.data.getLong(start)),
        Instant.ofEpochMilli(call.data.getLong(end)),
    )

    private fun answer(call: PluginCall, work: suspend () -> Unit) {
        scope.launch {
            try {
                work()
            } catch (caught: CancellationException) {
                throw caught
            } catch (_: Exception) {
                call.reject("Health data couldn't be read")
            }
        }
    }
}
