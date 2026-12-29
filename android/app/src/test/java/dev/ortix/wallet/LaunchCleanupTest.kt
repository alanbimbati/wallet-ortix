package dev.ortix.wallet

import android.content.ContextWrapper
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class LaunchCleanupTest {
    @get:Rule
    val data = TemporaryFolder()

    private fun file(path: String) = File(data.root, path).apply {
        parentFile!!.mkdirs()
        writeText(path)
    }

    /** Laid out as on a phone: the cache sits next to files/, both inside the app's data directory. */
    private val context = object : ContextWrapper(null) {
        override fun getDataDir() = data.root
        override fun getFilesDir() = File(data.root, "files")
        override fun getNoBackupFilesDir() = File(data.root, "no_backup")
        override fun getCacheDir() = File(data.root, "cache")
        override fun getExternalCacheDir() = File(data.root, "external/cache")
    }

    @Test
    fun theLightningNodeSurvivesAndTheCacheGoes() {
        val kept = listOf(
            "files/lnd/0123456789abcdef/data/graph/mainnet/channel.db",
            "files/lnd/0123456789abcdef/data/chain/bitcoin/mainnet/wallet.db",
            "files/lnd/0123456789abcdef/data/chain/bitcoin/mainnet/channel.backup",
            "files/ortix-channel-backup.txt",
            "files/arkade/arkade-a.realm",
            "databases/RKStorage",
        ).map(::file)
        listOf("cache/keyvalue.realm", "cache/picked/nested/file.psbt", "external/cache/qr.png").forEach(::file)

        LaunchCleanup.clear(context)

        kept.forEach { assertEquals(it.relativeTo(data.root).path, it.readText()) }
        assertEquals(emptyList<String>(), File(data.root, "cache").list()!!.toList())
        assertEquals(emptyList<String>(), File(data.root, "external/cache").list()!!.toList())
    }

    @Test
    fun aPhoneWithoutCacheDirectoriesIsFine() = LaunchCleanup.clear(context)
}
