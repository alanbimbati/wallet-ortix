package dev.ortix.wallet

import android.content.Context
import java.io.File

/**
 * "Clear Cache on Next Launch". Only the cache directories: filesDir holds the Lightning node (lnd/), the last channel
 * backup and the Ark swaps (arkade/), which cannot be downloaded again.
 */
object LaunchCleanup {
    fun clear(context: Context) {
        listOfNotNull(context.cacheDir, context.externalCacheDir).forEach { dir ->
            dir.listFiles()?.forEach(File::deleteRecursively)
        }
    }
}
