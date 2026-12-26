package com.journiv.shell

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.file.Files

class SavedFilesTest {
    @get:Rule val folder = TemporaryFolder()
    private lateinit var cache: File
    private val files get() = SavedFiles(cache)

    @Before
    fun prepare() {
        cache = folder.newFolder("cache")
        save("downloads/a/video.mp4", "0123456789")
    }

    private fun save(path: String, text: String) =
        File(cache, path).apply { parentFile!!.mkdirs() }.apply { writeText(text) }

    @Test
    fun `writes over parts and keeps the size`() {
        val changes = listOf(
            SavedFiles.Change(1, "free".toByteArray()),
            SavedFiles.Change(8, zeros = 2),
        )
        files.overwrite("downloads/a/video.mp4", changes)
        assertEquals("0free567\u0000\u0000", File(cache, "downloads/a/video.mp4").readText())
    }

    @Test
    fun `fills more than it holds in memory`() {
        val large = File(cache, "downloads/a/large").apply { writeBytes(ByteArray(200_000) { 1 }) }
        files.overwrite("downloads/a/large", listOf(SavedFiles.Change(1, zeros = 199_998)))
        val expected = ByteArray(200_000).also { it[0] = 1; it[199_999] = 1 }
        assertArrayEquals(expected, large.readBytes())
    }

    @Test
    fun `writes nothing if a part is outside the file`() {
        for (bad in listOf(
            SavedFiles.Change(9, "ab".toByteArray()),
            SavedFiles.Change(-1, "a".toByteArray()),
            SavedFiles.Change(0, zeros = -1),
            SavedFiles.Change(Long.MAX_VALUE, zeros = 5),
            SavedFiles.Change(5, zeros = Long.MAX_VALUE),
        )) {
            val changes = listOf(SavedFiles.Change(0, "x".toByteArray()), bad)
            assertThrows(IOException::class.java) { files.overwrite("downloads/a/video.mp4", changes) }
        }
        assertEquals("0123456789", File(cache, "downloads/a/video.mp4").readText())
    }

    @Test
    fun `refuses everything outside the folder`() {
        val outside = save("other/secret", "0123456789")
        save("downloads-too/secret", "0123456789")
        Files.createSymbolicLink(File(cache, "downloads/link").toPath(), outside.toPath())
        Files.createSymbolicLink(File(cache, "downloads/folder").toPath(), outside.parentFile!!.toPath())
        for (path in listOf(
            "other/secret", "downloads/../other/secret", "downloads/a/../../other/secret",
            "downloads-too/secret", "downloads/link", "downloads/folder/secret",
            "downloads", "downloads/a", "downloads/missing", "", "../cache/other/secret",
        )) assertThrows(path, IOException::class.java) {
            files.overwrite(path, listOf(SavedFiles.Change(0, "x".toByteArray())))
        }
        assertEquals("0123456789", outside.readText())
    }
}
