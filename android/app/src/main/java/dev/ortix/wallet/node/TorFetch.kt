package dev.ortix.wallet.node

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** HTTP through Tor, host names included: the phone never asks its DNS for them. */
fun torClient(socksPort: Int, timeoutSeconds: Long): OkHttpClient = OkHttpClient.Builder()
    .proxy(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", socksPort)))
    .connectTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
    .build()

/**
 * Gives LND the fee estimates when everything goes through Tor: LND asks for them directly, whatever its Tor settings.
 * Here it asks 127.0.0.1, and the answer comes from the onion service of mempool.space. LND's usual site
 * (nodes.lightning.computer) refuses most Tor exits.
 */
class FeeRelay(socksPort: Int) {
    // LND gives up after 10 seconds
    private val client = torClient(socksPort, 8).newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
    private val server = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    @Volatile private var last: ByteArray? = null

    val port get() = server.localPort

    init {
        thread(isDaemon = true, name = "fee-relay") {
            while (true) {
                try {
                    server.accept().use(::answer)
                } catch (e: Exception) {
                    Log.w("OrtixNode", "fee relay", e) // LND asks again later
                }
            }
        }
    }

    private fun fetch(): ByteArray? {
        try {
            client.newCall(Request.Builder().url(MEMPOOL).build()).execute().use {
                if (it.isSuccessful) last = toLndFees(it.body?.string().orEmpty()).toByteArray()
            }
        } catch (e: Exception) {
            Log.w("OrtixNode", "fees: " + e.message) // the last estimates are better than none
        }
        return last
    }

    private fun answer(socket: Socket) {
        socket.soTimeout = 5_000
        val input = socket.getInputStream().bufferedReader()
        while (!input.readLine().isNullOrEmpty()) Unit
        val body = fetch()
        val head = if (body == null) "502 Bad Gateway" else "200 OK"
        socket.getOutputStream().apply {
            write("HTTP/1.1 $head\r\nContent-Type: application/json\r\nContent-Length: ${body?.size ?: 0}\r\nConnection: close\r\n\r\n".toByteArray())
            body?.let { write(it) }
            flush()
        }
    }
}

private const val MEMPOOL = "http://mempoolhqx4isw62xs7abwphsq7ldayuidyx2v2oethdhhj6mlo2r6ad.onion/api/v1/fees/recommended"

/** mempool.space gives sat/vB by speed, LND wants sat/kvB by number of blocks. */
internal fun toLndFees(recommended: String): String {
    val fees = JSONObject(recommended)
    fun perKvB(name: String) = Math.round(fees.getDouble(name) * 1000)
    val byTarget = JSONObject()
        .put("2", perKvB("fastestFee"))
        .put("3", perKvB("halfHourFee"))
        .put("6", perKvB("hourFee"))
        .put("144", perKvB("economyFee"))
    return JSONObject().put("fee_by_block_target", byTarget).put("min_relay_feerate", perKvB("minimumFee")).toString()
}
