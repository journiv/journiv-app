package com.journiv.shell

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

/** Files the page saved to share them, in the app's cache. */
class SavedFiles(private val cache: File) {
    /** Writes `bytes` at a position, or as many zeros as `length` says. */
    class Change(val at: Long, val bytes: ByteArray?, val length: Long) {
        constructor(at: Long, bytes: ByteArray) : this(at, bytes, bytes.size.toLong())
        constructor(at: Long, zeros: Long) : this(at, null, zeros)
    }

    /**
     * Writes over parts of a file in `downloads`, whose size stays the same.
     * Nothing is written unless all of it fits.
     */
    fun overwrite(path: String, changes: List<Change>) {
        RandomAccessFile(locate(path), "rw").use { file ->
            val size = file.length()
            for (change in changes)
                if (change.at < 0 || change.length !in 0..size || change.at > size - change.length)
                    throw IOException("Outside the file")
            val zeros = ByteArray(1 shl 16)
            for (change in changes) {
                file.seek(change.at)
                if (change.bytes != null) {
                    file.write(change.bytes)
                    continue
                }
                var left = change.length
                while (left > 0) {
                    val count = minOf(left, zeros.size.toLong()).toInt()
                    file.write(zeros, 0, count)
                    left -= count
                }
            }
        }
    }

    /** Where `path` really is, after `..` and links. */
    private fun locate(path: String): File {
        val folder = File(cache, "downloads").canonicalFile.toPath()
        val file = File(cache, path).canonicalFile
        if (!file.toPath().startsWith(folder) || !file.isFile) throw IOException("Not a saved file")
        return file
    }
}
