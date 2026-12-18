package dev.ortix.wallet.node

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import org.torproject.jni.TorService
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket

/**
 * Tor inside the app (tor-android by the Guardian Project). It runs while someone holds it: the Lightning node for as
 * long as the app lives, the daily backup only for its upload.
 */
object TorRunner {
    private var holders = 0
    private var port = 0
    @Volatile private var service: TorService? = null

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            service = (binder as TorService.LocalBinder).service
        }

        override fun onServiceDisconnected(name: ComponentName) {
            service = null
        }
    }

    /** Starts Tor if needed. Returns the SOCKS port at once, while Tor is still connecting: see [await]. */
    @Synchronized
    fun acquire(context: Context): Int {
        val app = context.applicationContext
        if (holders == 0) {
            // Chosen once per process: LND is told the port when it starts and cannot change it later.
            // Not Tor's 9050, which Orbot uses.
            if (port == 0) port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
            TorService.getTorrc(app).writeText("SocksPort 127.0.0.1:$port\nClientOnly 1\nAvoidDiskWrites 1\n")
            if (!app.bindService(Intent(app, TorService::class.java), connection, Context.BIND_AUTO_CREATE)) {
                app.unbindService(connection)
                throw IOException("Tor cannot start")
            }
        }
        holders++
        return port
    }

    @Synchronized
    fun release(context: Context) {
        if (holders == 0 || --holders > 0) return
        service = null
        context.applicationContext.unbindService(connection)
    }

    /** Waits until Tor is connected. Not on the main thread. */
    fun await(timeoutMs: Long = 90_000) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val status = runCatching { service?.getInfo("status/circuit-established") }.getOrNull()
            if (status?.trim() == "1") return
            Thread.sleep(300)
        }
        throw IOException("Tor is not connected")
    }
}
