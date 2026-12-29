package com.journiv.app

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.webkit.MimeTypeMap
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.IntentCompat
import com.journiv.shell.LaunchAction
import com.journiv.shell.ShareInbox
import com.journiv.shell.SharedContent
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread

/**
 * "Journiv" in the share sheet of other apps. It copies what was shared, because
 * the permission to read it ends with this activity, and opens the app; the page
 * adds it to a new entry (frontend/docs/features/mobile-app.md). It shows nothing
 * of the journal, so it needs no unlocking.
 */
class ShareActivity : Activity() {
    private class NothingUsable : Exception()
    private class TooLarge : Exception()

    @Volatile
    private var isCancelled = false

    /** Whether something else was shared along with what the page can take. */
    @Volatile
    private var isIncomplete = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.share)
        setFinishOnTouchOutside(false)
        findViewById<Button>(R.id.close).setOnClickListener { finish() }
        thread {
            val problem = try {
                save()
                null
            } catch (caught: NothingUsable) {
                R.string.share_nothing_usable
            } catch (caught: TooLarge) {
                R.string.share_too_large
            } catch (caught: Exception) {
                // Also what another app's provider throws.
                R.string.share_failed
            }
            runOnUiThread { if (!isCancelled) finish(problem) }
        }
    }

    /** Android starts it again if it needed the memory. */
    override fun onDestroy() {
        super.onDestroy()
        isCancelled = true
    }

    private fun finish(problem: Int?) {
        if (problem == null) {
            // A page that isn't running looks for shares when it starts.
            LaunchAction.onShare()
            if (isIncomplete) Toast.makeText(this, R.string.share_incomplete, Toast.LENGTH_LONG).show()
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            finish()
            return
        }
        findViewById<View>(R.id.progress).visibility = View.GONE
        findViewById<TextView>(R.id.message).setText(problem)
        findViewById<Button>(R.id.close).setText(android.R.string.ok)
    }

    private fun save() {
        val inbox = ShareInbox(this)
        val folder = inbox.newShare()
        try {
            val content = content(folder)
            if (content == SharedContent()) throw NothingUsable()
            stopIfCancelled()
            inbox.add(content, folder)
        } finally {
            // Nothing is there any more if it was added.
            folder.deleteRecursively()
        }
    }

    private fun stopIfCancelled() {
        if (isCancelled) throw IOException("Cancelled")
    }

    private fun content(folder: File): SharedContent {
        val files = mutableListOf<SharedContent.Item>()
        val texts = mutableListOf<String>()
        var room = LARGEST_SHARE
        // A file: address could name one of the app's own private files.
        for (uri in streams().filter { it.scheme == ContentResolver.SCHEME_CONTENT }) {
            // Providers say "some bytes" of a file whose name has no ending.
            val type = contentResolver.getType(uri).takeUnless { it == "application/octet-stream" }
                ?: intent.type.orEmpty()
            if (type.startsWith("image/") || type.startsWith("video/")) {
                val copy = File(folder, "${files.size + 1}")
                room -= copy(uri, copy, room)
                files += SharedContent.Item(copy.name, name(uri, type), type)
            } else if (type == "text/plain") {
                val copy = File(folder, "text")
                copy(uri, copy, LARGEST_TEXT)
                texts += copy.readText()
                copy.delete()
            } else {
                isIncomplete = true
            }
        }
        val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString().orEmpty().trim()
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().trim()
        // Browsers share a page's address as the text, and its title as the subject.
        val isAddress = Regex("https?://\\S+", RegexOption.IGNORE_CASE).matches(text)
        if (!isAddress && text.isNotEmpty()) texts.add(0, text)
        if (subject.isNotEmpty() && texts.none { subject in it } && (isAddress || texts.isNotEmpty()))
            texts.add(0, subject)
        return SharedContent(
            texts.joinToString("\n").trim().ifEmpty { null },
            if (isAddress) text else null,
            files,
        )
    }

    private fun streams(): List<Uri> =
        if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))

    /** Returns its size. */
    private fun copy(uri: Uri, copy: File, limit: Long): Long {
        val source = contentResolver.openInputStream(uri) ?: throw IOException("Nothing to read")
        var size = 0L
        source.use { input ->
            copy.outputStream().use { output ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    stopIfCancelled()
                    size += count
                    if (size > limit) throw TooLarge()
                    output.write(buffer, 0, count)
                }
            }
        }
        return size
    }

    /** With an ending, because the server goes by it. */
    private fun name(uri: Uri, type: String): String {
        val name = contentResolver
            .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null }
            ?: type.substringBefore("/")
        val ending = MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
        // Not every dot is the start of an ending, as in "Photo 12.30".
        val hasEnding = MimeTypeMap.getSingleton().hasExtension(name.substringAfterLast(".", "").lowercase())
        return if (hasEnding || ending == null) name else "$name.$ending"
    }

    private companion object {
        /** More than the page can hold in memory. */
        const val LARGEST_SHARE = 500_000_000L
        const val LARGEST_TEXT = 1_000_000L
    }
}
