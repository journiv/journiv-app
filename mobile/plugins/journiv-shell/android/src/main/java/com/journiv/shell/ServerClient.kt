package com.journiv.shell

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import javax.net.ssl.SSLException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

/**
 * Why a request got no answer: `NativeErrorKind` in
 * frontend/src/platform/nativePlugins.ts. Android has no `localNetwork`: it asks
 * nobody about the home network while the app targets SDK 36.
 */
enum class ErrorKind(val code: String) {
    OFFLINE("offline"),
    DNS("dns"),
    REFUSED("refused"),
    TIMEOUT("timeout"),
    TLS("tls"),
    CANCELLED("cancelled"),
    OTHER("other");

    companion object {
        fun of(error: Throwable, isOnline: Boolean): ErrorKind {
            // Android wraps the system's own error, which has the reason.
            val reasons = generateSequence(error) { it.cause }.take(5)
                .mapNotNull { it.message }.joinToString()
            return when (error) {
                is SocketTimeoutException -> TIMEOUT
                is SSLException -> TLS
                is UnknownHostException -> if (isOnline) DNS else OFFLINE
                is ConnectException, is NoRouteToHostException -> when {
                    "ETIMEDOUT" in reasons -> TIMEOUT
                    !isOnline || "ENETUNREACH" in reasons -> OFFLINE
                    else -> REFUSED
                }
                else -> OTHER
            }
        }
    }
}

class NoAnswer(val kind: ErrorKind) : Exception(kind.code)

class ServerAnswer(val status: Int, val text: String, val location: String?) {
    val isSuccess get() = status in 200..299
}

/**
 * Sends requests to a Journiv server: no cookies, no cache, no redirects. A
 * redirect could carry a password or token to another server.
 */
class ServerClient(
    private val appVersion: String,
    private val isOnline: () -> Boolean = { true },
    private val timeoutMs: Long = 30_000,
) {
    /** Outlives a caller that gave up, so that its request can be cut off. */
    private val requests = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Throws [NoAnswer] when there is none. */
    suspend fun get(url: String): ServerAnswer = send(url, null, null)

    /** Throws [NoAnswer] when there is none. */
    suspend fun post(url: String, body: Map<String, String>, accessToken: String? = null) =
        send(url, JSONObject(body).toString().toByteArray(), accessToken)

    private suspend fun send(url: String, body: ByteArray?, accessToken: String?): ServerAnswer {
        val connection = try {
            URL(url).openConnection() as HttpURLConnection
        } catch (error: Exception) {
            throw NoAnswer(ErrorKind.OTHER)
        }
        val exchange = requests.async { exchange(connection, body, accessToken) }
        try {
            // The connection's own limits start again with every byte and every
            // address of the server.
            return withTimeout(timeoutMs) { exchange.await() }
        } catch (error: TimeoutCancellationException) {
            throw NoAnswer(ErrorKind.TIMEOUT)
        } finally {
            if (!exchange.isCompleted) {
                exchange.cancel()
                requests.launch { connection.disconnect() }
            }
        }
    }

    private fun exchange(
        connection: HttpURLConnection,
        body: ByteArray?,
        accessToken: String?,
    ): ServerAnswer = try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = timeoutMs.toInt()
        connection.readTimeout = timeoutMs.toInt()
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("X-Journiv-Client", "mobile")
        connection.setRequestProperty("X-Journiv-App-Version", appVersion)
        accessToken?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
        if (body != null) {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body) }
        }
        val status = connection.responseCode
        if (status < 0) throw NoAnswer(ErrorKind.OTHER)
        ServerAnswer(status, readBody(connection, status), connection.getHeaderField("Location"))
    } catch (error: IOException) {
        throw NoAnswer(ErrorKind.of(error, isOnline()))
    } catch (error: RuntimeException) {
        // For an address that can't be requested.
        throw NoAnswer(ErrorKind.OTHER)
    } finally {
        connection.disconnect()
    }

    private fun readBody(connection: HttpURLConnection, status: Int): String {
        val stream = (if (status >= 400) connection.errorStream else connection.inputStream)
            ?: return ""
        val body = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (body.size() < MAX_BODY_BYTES) {
            val count = stream.read(buffer, 0, minOf(buffer.size, MAX_BODY_BYTES - body.size()))
            if (count < 0) break
            body.write(buffer, 0, count)
        }
        return body.toString("UTF-8")
    }

    companion object {
        /**
         * Longer than any answer to these requests, and what someone may type
         * can lead anywhere, such as to an endless stream.
         */
        const val MAX_BODY_BYTES = 1_000_000
    }
}
