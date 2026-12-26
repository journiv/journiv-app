package com.journiv.shell

import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

class MediaAnswer(
    val status: Int,
    val type: String,
    val headers: Map<String, String>,
    val body: InputStream,
)

/**
 * Gets images, sound and video from a server without HTTPS for the page, which
 * the web view doesn't allow to load them itself: `mediaBase` in
 * frontend/src/lib/mediaUrl.ts.
 *
 * What it returns counts as the app's own, so it is only ever media: a script
 * or page from there would have the app's rights. It sends nothing secret; the
 * address has its own permission.
 */
class MediaRelay(private val timeoutMs: Int = 30_000) {
    /** [address] is what follows [PATH], with its query. */
    fun get(address: String, range: String?): MediaAnswer {
        val connection = try {
            URL("http://$address").openConnection() as HttpURLConnection
        } catch (error: Exception) {
            return refusal(400)
        }
        return try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = timeoutMs
            connection.readTimeout = timeoutMs
            // Compressed, the length wouldn't match.
            connection.setRequestProperty("Accept-Encoding", "identity")
            range?.let { connection.setRequestProperty("Range", it) }
            val status = connection.responseCode
            val type = connection.contentType.orEmpty().substringBefore(";").trim().lowercase()
            if (status !in 200..299 || MEDIA.none { type.startsWith(it) }) {
                connection.disconnect()
                return refusal(if (status in 400..599) status else 502)
            }
            val start = if (status == 206) firstByte(connection.getHeaderField("Content-Range")) else 0
            val headers = PASSED_ON.mapNotNull { name ->
                connection.getHeaderField(name)?.let { name to it }
            }.toMap() + ("X-Content-Type-Options" to "nosniff")
            MediaAnswer(status, type, headers, Body(connection, start))
        } catch (error: IOException) {
            connection.disconnect()
            refusal(502)
        } catch (error: RuntimeException) {
            // For an address that can't be requested.
            connection.disconnect()
            refusal(400)
        }
    }

    private fun refusal(status: Int) =
        MediaAnswer(status, "text/plain", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun firstByte(contentRange: String?): Long =
        contentRange?.substringAfter("bytes ", "")?.substringBefore("-")?.toLongOrNull() ?: 0

    /**
     * For a request with a range, the web view expects the whole file and skips
     * to the range itself. The server already did, so that skip is only counted.
     */
    private class Body(private val connection: HttpURLConnection, private var toSkip: Long) :
        FilterInputStream(connection.inputStream) {

        /** Unknown until the skip is done: the web view would take it for the
         *  size of the file and refuse a range beyond it. */
        override fun available(): Int = if (toSkip > 0) 0 else super.available()

        override fun skip(count: Long): Long {
            if (toSkip == 0L) return super.skip(count)
            val skipped = minOf(count, toSkip)
            toSkip -= skipped
            return skipped
        }

        /** Not the stream's own, which first reads what is left of it. */
        override fun close() = connection.disconnect()
    }

    companion object {
        /** On the page's own origin. */
        const val PATH = "/_journiv_media_/"

        private val MEDIA = listOf("image/", "audio/", "video/")
        private val PASSED_ON = listOf(
            "Accept-Ranges", "Cache-Control", "Content-Length", "Content-Range",
            "ETag", "Last-Modified",
        )
    }
}
