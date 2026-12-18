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
    /** the backup screen waits for the folder picker */
    private var folderPick: Promise? = null
    // the Google login waits for the browser: its own thread, so backups go on meanwhile
    private val loginThread = Executors.newSingleThreadExecutor()

    init {
        ctx.addActivityEventListener(object : ActivityEventListener {
            override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
                if (requestCode != PICK_FOLDER) return
                val promise = folderPick ?: return
                folderPick = null
                val tree = data?.data
                if (resultCode != Activity.RESULT_OK || tree == null) return promise.resolve(null)
                backupThread.answer(promise) { backup.chooseFolder(tree) }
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
        } catch (e: DriveBackup.LoginCancelled) {
            promise.reject("E_CANCELLED", e.message, e)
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

    @ReactMethod
    fun driveStatus(promise: Promise) = backupThread.answer(promise) {
        Arguments.createMap().apply {
            putBoolean("isConfigured", backup.drive.isConfigured)
            putBoolean("isLinked", backup.drive.isLinked)
            putString("account", backup.drive.account)
            putDouble("lastSaved", backup.drive.lastSaved.toDouble())
            putBoolean("isCurrentSaved", backup.isDriveCurrent)
            putString("error", backup.drive.error)
        }
    }

    /**
     * Google's login in the phone's browser. Resolves the account once the backup of [name] went up (or failed, which
     * the status shows). Rejects E_CANCELLED after [driveLoginCancel].
     */
    @ReactMethod
    fun driveLogin(name: String, promise: Promise) = loginThread.answer(promise) {
        val account = backup.drive.login(
            open = { url -> ctx.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) },
            done = android.net.Uri.parse("intent:#Intent;action=$BACK_FROM_LOGIN;package=${ctx.packageName};end"),
        )
        backupThread.submit { backup.linkDrive(name) }.get()
        account
    }

    @ReactMethod
    fun driveLoginCancel() = backup.drive.cancelLogin()

    @ReactMethod
    fun driveSave(promise: Promise) = backupThread.answer(promise) {
        backup.saveToDrive()
        null
    }

    /** The backup of [name] in Drive, null if this account has none */
    @ReactMethod
    fun driveRead(name: String, promise: Promise) = backupThread.answer(promise) { backup.drive.read(name) }

    @ReactMethod
    fun driveUnlink(promise: Promise) = backupThread.answer(promise) {
        backup.unlinkDrive()
        null
    }

    @ReactMethod
    fun telegramDisconnect(promise: Promise) = backupThread.answer(promise) {
        backup.disconnect()
        null
    }
}

/** The page Google's login ends on opens this, to bring the user back (MainActivity, AndroidManifest.xml) */
private const val BACK_FROM_LOGIN = "dev.ortix.wallet.BACK_FROM_LOGIN"
private const val PICK_FOLDER = 0x0b7d

class OrtixNodePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(OrtixNodeModule(reactContext))
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
