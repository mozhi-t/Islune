package io.github.mozhit.islune.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class DocumentNamesTest {
    @Test
    fun onlyVerifiedUpdatesRequestTheAndroidInstallerMimeType() {
        assertEquals("application/octet-stream", DocumentNames.exportType("other.apk"))
        assertEquals("application/vnd.android.package-archive", DocumentNames.exportType("Islune.apk", true))
        assertEquals("text/plain", DocumentNames.exportType("notes.txt", true))
    }

    @Test
    fun exportsUseATypeThatPreservesTheDocumentExtension() {
        assertEquals("text/markdown", DocumentNames.exportType("笔记.MD"))
        assertEquals("text/markdown", DocumentNames.exportType("notes.markdown"))
        assertEquals("text/plain", DocumentNames.exportType("a.b.txt"))
        assertEquals("application/json", DocumentNames.exportType("records.json"))
        assertEquals("application/octet-stream", DocumentNames.exportType("archive.islune-backup"))
    }

    @Test
    fun acceptsPreviouslyExportedCopiesWithoutStrippingOtherSuffixes() {
        assertEquals("笔记 (1).md", DocumentNames.forImport("笔记.md (1)"))
        assertEquals("a.b (12).MD", DocumentNames.forImport("a.b.MD (12)"))
        for (name in listOf("笔记 (1).md", "笔记.md", "a.md (foo)", "a.md (2).bin", "a.bin (1)")) {
            assertEquals(name, DocumentNames.forImport(name))
        }
    }
}
