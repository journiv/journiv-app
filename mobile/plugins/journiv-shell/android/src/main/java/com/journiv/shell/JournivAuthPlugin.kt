package com.journiv.shell

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/** The page's way to [AuthService]. */
@CapacitorPlugin(name = "JournivAuth")
class JournivAuthPlugin : Plugin() {
    /** Never cancelled: a sign-out has to finish even if the screen is closed. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var auth: AuthService
    private lateinit var signInWindow: SignInWindow

    override fun load() {
        auth = AuthService.shared(context)
        signInWindow = SignInWindow(activity)
    }

    @PluginMethod
    fun probeServer(call: PluginCall) = answer(call) { server ->
        val path = call.required("path")
        if (path !in PROBE_PATHS) throw InvalidCall()
        auth.probe(server, path)
    }

    @PluginMethod
    fun login(call: PluginCall) = answer(call) { server ->
        auth.login(server, call.required("email"), call.required("password"))
    }

    @PluginMethod
    fun changePassword(call: PluginCall) = answer(call) { server ->
        auth.changePassword(
            server,
            accessToken = call.required("accessToken"),
            current = call.required("currentPassword"),
            new = call.required("newPassword"),
        )
    }

    @PluginMethod
    fun refresh(call: PluginCall) = answer(call) { server -> auth.refresh(server) }

    @PluginMethod
    fun clearSession(call: PluginCall) = answer(call) { server ->
        auth.clearSession(server)
        emptyMap()
    }

    @PluginMethod
    fun startOidc(call: PluginCall) = answer(call) { server ->
        val origin = ServerAddress.parse(call.getString("oidcOrigin")) ?: throw InvalidCall()
        val request = SingleSignOnRequest()
        try {
            val callback = signInWindow.open(request.loginUrl(origin), auth.asksWhoSignsIn(server)) {
                request.outcome(it) != SingleSignOnRequest.Outcome.Invalid
            }
            when (val outcome = request.outcome(callback)) {
                is SingleSignOnRequest.Outcome.Ticket ->
                    auth.exchange(server, outcome.ticket, request.verifier)
                is SingleSignOnRequest.Outcome.Refused -> {
                    auth.singleSignOnRefused(server, outcome.code)
                    val body = JSONObject().put("detail", outcome.code).toString()
                    mapOf("status" to 400, "body" to body)
                }
                SingleSignOnRequest.Outcome.Invalid -> throw NoAnswer(ErrorKind.OTHER)
            }
        } catch (error: NoAnswer) {
            mapOf("errorKind" to error.kind.code)
        }
    }

    override fun handleOnNewIntent(intent: Intent) {
        intent.dataString?.let(signInWindow::openedWith)
    }

    /** Runs [work] for the call's server and sends its result to the page. */
    private fun answer(call: PluginCall, work: suspend (ServerAddress) -> Answer) {
        scope.launch {
            try {
                val server = ServerAddress.parse(call.getString("serverUrl")) ?: throw InvalidCall()
                val result = JSObject()
                work(server).forEach { (name, value) -> result.put(name, value) }
                call.resolve(result)
            } catch (error: Exception) {
                call.reject(error.message ?: error.toString())
            }
        }
    }

    private companion object {
        val PROBE_PATHS = listOf("/api/v1/instance/config", "/api/v1/health")
    }
}

/** The page called a method wrongly. */
private class InvalidCall : Exception("Missing or invalid argument")

private fun PluginCall.required(name: String) = getString(name) ?: throw InvalidCall()
