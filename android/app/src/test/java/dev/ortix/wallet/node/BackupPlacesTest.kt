package dev.ortix.wallet.node

import org.junit.Assert.assertEquals
import org.junit.Test

class BackupPlacesTest {
    /** Google answers on 127.0.0.1 with the code, URL-encoded; the browser also asks for /favicon.ico */
    @Test
    fun theLoginAnswerIsRead() {
        val query = DriveBackup.queryOf("GET /?state=abc&code=4%2F0AeaY&scope=email%20openid HTTP/1.1")
        assertEquals("4/0AeaY", query["code"])
        assertEquals("abc", query["state"])
        assertEquals("email openid", query["scope"])
        assertEquals(emptyMap<String, String>(), DriveBackup.queryOf("GET /favicon.ico HTTP/1.1"))
        assertEquals("access_denied", DriveBackup.queryOf("GET /?error=access_denied&state=abc HTTP/1.1")["error"])
    }

    @Test
    fun theFolderIsShownAsAPath() {
        assertEquals("Syncthing/Wallet", LocalFolder.labelOf("primary:Syncthing/Wallet"))
        assertEquals("1234-ABCD/Backup", LocalFolder.labelOf("1234-ABCD:Backup"))
        assertEquals("/", LocalFolder.labelOf("primary:"))
    }
}
