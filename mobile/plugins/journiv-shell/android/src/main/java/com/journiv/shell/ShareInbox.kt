package com.journiv.shell

import android.content.Context
import java.io.File
import java.io.IOException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/** One use of the share sheet. */
data class SharedContent(
    /** For a web page, its title. */
    val text: String? = null,
    val url: String? = null,
    val files: List<Item> = emptyList(),
) {
    /** `path` is the name in the share's folder; once taken, the whole path.
     *  `type` is the MIME type. */
    data class Item(val path: String, val name: String, val type: String)

    fun toJson(): JSONObject = JSONObject()
        .put("text", text)
        .put("url", url)
        .put("files", JSONArray(files.map {
            JSONObject().put("path", it.path).put("name", it.name).put("type", it.type)
        }))

    companion object {
        fun fromJson(json: JSONObject): SharedContent {
            val files = json.getJSONArray("files")
            return SharedContent(
                if (json.has("text")) json.getString("text") else null,
                if (json.has("url")) json.getString("url") else null,
                (0 until files.length()).map {
                    val file = files.getJSONObject(it)
                    Item(file.getString("path"), file.getString("name"), file.getString("type"))
                },
            )
        }
    }
}

/** Where the share sheet leaves things for the page. */
class ShareInbox(private val folder: File) {
    constructor(context: Context) : this(File(context.filesDir, "shared"))

    /** A folder to copy files into. The page doesn't see it until `add`. */
    fun newShare(): File {
        val share = File(folder, UNFINISHED + UUID.randomUUID())
        if (!share.mkdirs()) throw IOException("No room for a share")
        return share
    }

    fun add(content: SharedContent, share: File) {
        File(share, CONTENT).writeText(content.toJson().toString())
        // Sorts by time.
        val name = "${System.currentTimeMillis()}-${UUID.randomUUID()}"
        if (!share.renameTo(File(folder, name))) throw IOException("The share is gone")
    }

    /** What the page hasn't taken yet, oldest first. */
    fun waiting(): List<String> = names().filter { !it.startsWith(UNFINISHED) }.sorted()

    /**
     * Moves everything into another folder, so that nothing is offered twice, not
     * even if the page can't cope with it. A share that can't be moved stays, and
     * doesn't hold up the others.
     */
    fun take(destination: File): List<SharedContent> {
        destination.mkdirs()
        return waiting().mapNotNull { name ->
            val share = File(destination, name)
            if (!File(folder, name).renameTo(share)) return@mapNotNull null
            try {
                val content = SharedContent.fromJson(JSONObject(File(share, CONTENT).readText()))
                content.copy(files = content.files.map { it.copy(path = File(share, it.path).path) })
            } catch (caught: Exception) {
                null
            }
        }
    }

    /** Also what is still being copied: `add` then fails, and people are asked to
     *  share again. */
    fun removeAll() {
        folder.deleteRecursively()
    }

    /** What was still being copied when Android stopped the app. */
    fun removeAbandoned() {
        val yesterday = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        for (name in names()) {
            val share = File(folder, name)
            if (name.startsWith(UNFINISHED) && share.lastModified() < yesterday) share.deleteRecursively()
        }
    }

    private fun names() = folder.list().orEmpty()

    private companion object {
        const val CONTENT = "content.json"
        const val UNFINISHED = "unfinished-"
    }
}
