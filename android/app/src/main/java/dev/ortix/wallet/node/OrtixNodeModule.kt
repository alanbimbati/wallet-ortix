package dev.ortix.wallet.node

import android.app.Activity
import android.content.Intent
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.util.concurrent.Executors

/** What the Lightning node needs from Android: Tor and the copies of the channel backup. */
class OrtixNodeModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    private val backup = ChannelBackup(ctx)
    // Uploads wait for Tor: they must not hold up the start of the node.
    private val torThread = Executors.newSingleThreadExecutor()
    private val backupThread = Executors.newSingleThreadExecutor()
    private val lndThread = Executors.newSingleThreadExecutor()
    private var torPort = 0
    private var feeRelay: FeeRelay? = null
    /** the backup screen waits for the file picker */
    private var cloudPick: Promise? = null
    /** ...or for the folder picker */
    private var folderPick: Promise? = null

    init {
        ctx.addActivityEventListener(object : ActivityEventListener {
            override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
                if (requestCode == PICK_FOLDER) {
                    val promise = folderPick ?: return
                    folderPick = null
                    val tree = data?.data
                    if (resultCode != Activity.RESULT_OK || tree == null) return promise.resolve(null)
                    backupThread.answer(promise) { backup.chooseFolder(tree) }
                    return
                }
                if (requestCode != PICK_CLOUD) return
                val promise = cloudPick ?: return
                cloudPick = null
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) return promise.resolve(false)
                backupThread.answer(promise) {
                    backup.linkCloud(uri)
                    true
                }
            }

            override fun onNewIntent(intent: Intent) {}
        })
    }

    override fun getName() = "OrtixNode"

    private fun java.util.concurrent.ExecutorService.answer(promise: Promise, action: () -> Any?) = execute {
        try {
            promise.resolve(action())
        } catch (e: ChannelBackup.Refused) {
            promise.reject("E_HTTP_${e.status}", e.message, e)
        } catch (e: Exception) {
            promise.reject("E_NODE", e.message ?: e.javaClass.simpleName, e)
        }
    }

    /** liblnd.so is not linked with the app (patch of react-native-turbo-lnd): loaded here, before the first call. */
    @ReactMethod
    fun preloadLnd(promise: Promise) = lndThread.answer(promise) {
        System.loadLibrary("lnd")
        null
    }

    /** Starts Tor for the rest of the app's life and gives its SOCKS port, without waiting for the connection. */
    @ReactMethod
    fun startTor(promise: Promise) = torThread.answer(promise) {
        if (torPort == 0) torPort = TorRunner.acquire(ctx)
        torPort
    }

    @ReactMethod
    fun awaitTor(promise: Promise) = torThread.answer(promise) {
        TorRunner.await()
        null
    }

    /** Local address that gives LND the fee estimates through Tor: see [FeeRelay]. After [startTor]. */
    @ReactMethod
    fun relayFees(promise: Promise) = torThread.answer(promise) {
        val relay = feeRelay ?: FeeRelay(torPort).also { feeRelay = it }
        "http://127.0.0.1:${relay.port}/"
    }

    @ReactMethod
    fun saveBackup(name: String, contents: String, promise: Promise) = backupThread.answer(promise) { backup.save(name, contents) }

    @ReactMethod
    fun clearBackup(promise: Promise) = backupThread.answer(promise) {
        backup.clear()
        null
    }

    @ReactMethod
    fun telegramStatus(promise: Promise) = backupThread.answer(promise) {
        Arguments.createMap().apply {
            putBoolean("isConnected", backup.isConnected)
            putDouble("lastSent", backup.lastSent.toDouble())
            putBoolean("isCurrentSent", backup.isCurrentSent)
        }
    }

    @ReactMethod
    fun telegramCode(promise: Promise) = backupThread.answer(promise) { backup.code() }

    @ReactMethod
    fun telegramConnect(url: String, promise: Promise) = backupThread.answer(promise) {
        backup.connect(url)
        null
    }

    @ReactMethod
    fun telegramSend(promise: Promise) = backupThread.answer(promise) {
        backup.send()
        null
    }

    /** Opens the file picker to create the cloud file. Resolves false if the user goes back. */
    @ReactMethod
    fun cloudLink(name: String, promise: Promise) {
        val activity = ctx.currentActivity ?: return promise.reject("E_NODE", "No activity")
        cloudPick?.resolve(false)
        cloudPick = promise
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_TITLE, name)
        try {
            activity.startActivityForResult(intent, PICK_CLOUD)
        } catch (e: Exception) {
            cloudPick = null
            promise.reject("E_NODE", e.message ?: e.javaClass.simpleName, e)
        }
    }

    /** Opens the folder picker. Resolves the new path, or null if the user goes back. */
    @ReactMethod
    fun folderChoose(promise: Promise) {
        val activity = ctx.currentActivity ?: return promise.reject("E_NODE", "No activity")
        folderPick?.resolve(null)
        folderPick = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        try {
            activity.startActivityForResult(intent, PICK_FOLDER)
        } catch (e: Exception) {
            folderPick = null
            promise.reject("E_NODE", e.message ?: e.javaClass.simpleName, e)
        }
    }

    @ReactMethod
    fun folderReset(promise: Promise) = backupThread.answer(promise) { backup.resetFolder() }

    @ReactMethod
    fun folderStatus(promise: Promise) = backupThread.answer(promise) {
        Arguments.createMap().apply {
            putBoolean("isCustom", backup.folder.isLinked)
            putString("place", backup.phonePlace)
            putString("error", backup.folder.error)
        }
    }

    @ReactMethod
    fun cloudStatus(promise: Promise) = backupThread.answer(promise) {
        Arguments.createMap().apply {
            putBoolean("isLinked", backup.cloud.isLinked)
            putString("place", backup.cloud.place)
            putString("fileName", backup.cloud.fileName)
            putDouble("lastSaved", backup.cloud.lastSaved.toDouble())
            putBoolean("isCurrentSaved", backup.isCloudCurrent)
            putString("error", backup.cloud.error)
        }
    }

    @ReactMethod
    fun cloudSave(promise: Promise) = backupThread.answer(promise) {
        backup.saveInCloud()
        null
    }

    @ReactMethod
    fun cloudUnlink(promise: Promise) = backupThread.answer(promise) {
        backup.unlinkCloud()
        null
    }

    @ReactMethod
    fun telegramDisconnect(promise: Promise) = backupThread.answer(promise) {
        backup.disconnect()
        null
    }

    /** Node online with the app closed: starts the service or changes its notification. */
    @ReactMethod
    fun keepOnline(channelName: String, title: String, text: String, promise: Promise) = backupThread.answer(promise) {
        NodeService.show(ctx, channelName, title, text)
        null
    }

    @ReactMethod
    fun stopKeepOnline(promise: Promise) = backupThread.answer(promise) {
        NodeService.stop(ctx)
        null
    }

    @ReactMethod
    fun notifyReceived(channelName: String, title: String, text: String, promise: Promise) = backupThread.answer(promise) {
        NodeService.received(ctx, channelName, title, text)
        null
    }
}

private const val PICK_CLOUD = 0x0b7c
private const val PICK_FOLDER = 0x0b7d

class OrtixNodePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(OrtixNodeModule(reactContext))
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
