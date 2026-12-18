package dev.ortix.wallet.node

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

/**
 * Copies of LND's channel backup: one in the phone's Download folder, and one a day in a Telegram channel through
 * @OrtixifyBot. The file is encrypted by LND with a key from the 24 words.
 *
 * The bot has no public address, only an onion service. It learns where to post from a message the user writes in the
 * channel: the hash of a random token that stays here.
 */
class ChannelBackup(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("ortix_channel_backup", Context.MODE_PRIVATE)
    private val current = File(app.filesDir, "ortix-channel-backup.txt")
    /** The copy in Google Drive. Its own preferences: [disconnect] clears the Telegram ones. */
    val drive = DriveBackup(app)
    /** The folder on the phone chosen by the user (a Syncthing folder, say). Without one: Download/Wallet Ortix. */
    val folder = LocalFolder(app)

    class Refused(val status: Int) : IOException("HTTP $status")

    val isConnected get() = prefs.getBoolean(CONNECTED, false)
    val lastSent get() = prefs.getLong(LAST_SENT, 0)
    val hasFile get() = current.exists()
    val isCurrentSent get() = hasFile && prefs.getString(SENT_HASH, null) == sha256(current.readText())

    /** Keeps the backup for the next uploads and writes it on the phone and in Drive. Returns where, for the user. */
    fun save(name: String, contents: String): String {
        val tmp = File(app.filesDir, current.name + ".tmp")
        tmp.writeText(contents)
        if (!tmp.renameTo(current)) throw IOException("Backup not saved")
        prefs.edit().putString(NAME, name).apply()
        val path = saveOnPhone(name, contents)
        // the local copy is made: a Drive write that fails is shown in the backup screen and tried again every day
        runCatching { saveToDrive() }
        return path
    }

    val isDriveCurrent get() = hasFile && drive.isCurrent(current.readText())

    /** Writes the last saved backup in Drive, if the user logged in and it is not there yet. */
    fun saveToDrive() {
        val name = prefs.getString(NAME, null)
        if (!drive.isLinked || !hasFile || name == null) return
        val contents = current.readText()
        if (!drive.isCurrent(contents)) drive.write(name, contents)
    }

    /** Right after the login: the current backup goes up now, every new one after, and once a day if one failed. */
    fun linkDrive(name: String) {
        prefs.edit().putString(NAME, name).apply()
        runCatching { saveToDrive() } // shown in the backup screen if it fails; the login stays
        scheduleDaily()
    }

    fun unlinkDrive() {
        drive.unlink()
        if (!isConnected) WorkManager.getInstance(app).cancelUniqueWork(WORK)
    }

    /** Where the phone copy goes, for the user: the chosen folder or Download */
    val phonePlace get() = folder.label ?: "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER"

    /** The folder the user just picked: the current backup is written there now, and every new one after. */
    fun chooseFolder(tree: Uri): String {
        val previous = folder.uri
        folder.link(tree)
        val path = try {
            val name = prefs.getString(NAME, null)
            if (hasFile && name != null) folder.write(name, current.readText()) else phonePlace
        } catch (e: Exception) {
            folder.unlink()
            previous?.let { runCatching { folder.link(it) } }
            throw e
        }
        if (previous != null && previous != tree) folder.release(previous)
        return path
    }

    /** Back to Download/Wallet Ortix. The file in the old folder stays, it belongs to the user. */
    fun resetFolder(): String {
        folder.uri?.let(folder::release)
        folder.unlink()
        val name = prefs.getString(NAME, null)
        return if (hasFile && name != null) saveInDownloads(name, current.readText()) else phonePlace
    }

    private fun saveOnPhone(name: String, contents: String): String {
        if (!folder.isLinked) return saveInDownloads(name, contents)
        // a folder that is gone (deleted, access taken away) must not leave the phone without a copy
        return try {
            folder.write(name, contents)
        } catch (e: Exception) {
            saveInDownloads(name, contents)
        }
    }

    /** No channels left: nothing to send anymore. The copy in Download stays, it belongs to the user. */
    fun clear() {
        current.delete()
    }

    private fun saveInDownloads(name: String, contents: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Older Androids need a permission for the shared folder: the app's own one does not.
            val file = File(app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name)
            file.writeText(contents)
            return file.path
        }
        val folder = "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER/"
        val resolver = app.contentResolver
        val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val mine = resolver.query(
            collection,
            arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
            arrayOf(folder, name),
            null,
        )?.use { if (it.moveToFirst()) android.content.ContentUris.withAppendedId(collection, it.getLong(0)) else null }
        val uri = mine ?: resolver.insert(
            collection,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, "text/plain")
                put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
            },
        ) ?: throw IOException("Download folder not available")
        (resolver.openOutputStream(uri, "wt") ?: throw IOException("Download folder not available")).use { it.write(contents.toByteArray()) }
        return folder + name
    }

    /** What the user writes in the channel. The same one until [disconnect]. */
    fun code(): String {
        val token = prefs.getString(TOKEN, null) ?: ByteArray(32).also { SecureRandom().nextBytes(it) }
            .joinToString("") { "%02x".format(it) }
            .also { prefs.edit().putString(TOKEN, it).apply() }
        return sha256(token)
    }

    /** Checks that the bot knows this code, then turns on the daily upload. */
    fun connect(url: String) {
        post(url, "")
        prefs.edit().putBoolean(CONNECTED, true).putString(URL, url).apply()
        scheduleDaily()
    }

    /** Once a day, even with the app closed: Telegram, and Drive if the last write failed. */
    private fun scheduleDaily() {
        val daily = PeriodicWorkRequestBuilder<DailyBackupWorker>(24, TimeUnit.HOURS)
            .setInitialDelay(24, TimeUnit.HOURS) // the app sends the first one itself
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(app).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, daily)
    }

    fun disconnect() {
        if (!drive.isLinked) WorkManager.getInstance(app).cancelUniqueWork(WORK)
        prefs.edit().clear().apply()
    }

    /** Uploads the last saved backup. Not on the main thread. */
    fun send() {
        val url = prefs.getString(URL, null)
        if (!isConnected || url == null || !hasFile) return
        val contents = current.readText()
        post(url, contents)
        prefs.edit().putLong(LAST_SENT, System.currentTimeMillis()).putString(SENT_HASH, sha256(contents)).apply()
    }

    private fun post(url: String, body: String) {
        val token = prefs.getString(TOKEN, null) ?: throw Refused(404)
        val port = TorRunner.acquire(app)
        try {
            TorRunner.await()
            val request = Request.Builder().url(url).header("Authorization", "Bearer $token").post(body.toByteArray().toRequestBody()).build()
            torClient(port, 60).newCall(request).execute().use { if (it.code != 204) throw Refused(it.code) }
        } finally {
            TorRunner.release(app)
        }
    }

    companion object {
        private const val FOLDER = "Wallet Ortix"
        private const val WORK = "ortix-channel-backup"
        private const val TOKEN = "token"
        private const val URL = "url"
        private const val CONNECTED = "connected"
        private const val LAST_SENT = "lastSent"
        private const val SENT_HASH = "sentHash"
        private const val NAME = "name"

        internal fun sha256(text: String) =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
    }
}

/** Runs with the app closed too. LND is not needed: the file only changes when a channel opens or closes. */
class DailyBackupWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val backup = ChannelBackup(applicationContext)
        // Drive out of reach (login expired, no network) must not stop the Telegram copy
        val cloud = runCatching { backup.saveToDrive() }
        return try {
            backup.send()
            if (cloud.isFailure && runAttemptCount < 5) Result.retry() else Result.success()
        } catch (e: ChannelBackup.Refused) {
            // 404: the channel was unlinked. Trying again now cannot help.
            if (e.status == 404) Result.failure() else Result.retry()
        } catch (e: Exception) {
            if (runAttemptCount < 5) Result.retry() else Result.failure()
        }
    }
}

/**
 * A folder on the phone picked with Android's folder picker (ACTION_OPEN_DOCUMENT_TREE), for example one synced by
 * Syncthing. The backup keeps its name there and is overwritten at every change, so the sync sees one file.
 */
class LocalFolder(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("ortix_local_folder", Context.MODE_PRIVATE)
    private val resolver = app.contentResolver

    val uri: Uri? get() = prefs.getString(URI, null)?.let(Uri::parse)
    val isLinked get() = uri != null
    /** Why the last write failed (the backup then went to Download), null if it worked */
    val error: String? get() = prefs.getString(ERROR, null)
    /** "Syncthing/Wallet" for primary:Syncthing/Wallet, null without a folder */
    val label: String? get() = uri?.let { labelOf(DocumentsContract.getTreeDocumentId(it)) }

    fun link(tree: Uri) {
        resolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        prefs.edit().clear().putString(URI, tree.toString()).apply()
    }

    fun unlink() {
        prefs.edit().clear().apply()
    }

    fun release(tree: Uri) {
        runCatching { resolver.releasePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
    }

    /** Writes the file (created the first time) and returns its path for the user. */
    fun write(name: String, contents: String): String {
        val tree = uri ?: throw IOException("No folder")
        try {
            val file = find(tree, name) ?: DocumentsContract.createDocument(
                resolver,
                DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)),
                "text/plain",
                name,
            ) ?: throw IOException("Cannot create $name")
            (resolver.openOutputStream(file, "wt") ?: throw FileNotFoundException(file.toString())).use { it.write(contents.toByteArray()) }
            prefs.edit().remove(ERROR).apply()
            return "${label ?: ""}/$name"
        } catch (e: Exception) {
            prefs.edit().putString(ERROR, e.message ?: e.javaClass.simpleName).apply()
            throw e
        }
    }

    private fun find(tree: Uri, name: String): Uri? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        return resolver.query(
            children,
            arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null,
        )?.use {
            while (it.moveToNext()) {
                if (it.getString(1) == name) return@use DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0))
            }
            null
        }
    }

    companion object {
        private const val URI = "uri"
        private const val ERROR = "error"

        /** primary:Syncthing/Wallet → Syncthing/Wallet; 1234-ABCD:Backup → 1234-ABCD/Backup (SD card) */
        fun labelOf(documentId: String): String {
            val (volume, path) = documentId.split(':', limit = 2).let { it[0] to it.getOrElse(1) { "" } }
            val root = if (volume == "primary") "" else volume
            return listOf(root, path).filter { it.isNotEmpty() }.joinToString("/").ifEmpty { "/" }
        }
    }
}
