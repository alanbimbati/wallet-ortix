package dev.ortix.wallet.node

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class CloudCopyTest {
    @Test
    fun aLongerBackupIsWrittenAsItIs() {
        assertArrayEquals("abcdef".toByteArray(), CloudCopy.padded("abcdef", 3))
    }

    /** A provider that cannot truncate keeps the tail of the old file: newlines, which the restore trims. */
    @Test
    fun aShorterBackupCoversTheOldOne() {
        val bytes = CloudCopy.padded("abc", 6)
        assertEquals(6, bytes.size)
        assertEquals("abc", String(bytes).trim())
    }

    @Test
    fun theFolderIsShownAsAPath() {
        assertEquals("Syncthing/Wallet", LocalFolder.labelOf("primary:Syncthing/Wallet"))
        assertEquals("1234-ABCD/Backup", LocalFolder.labelOf("1234-ABCD:Backup"))
        assertEquals("/", LocalFolder.labelOf("primary:"))
    }
}
