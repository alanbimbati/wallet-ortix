package dev.ortix.wallet.tangem

import android.nfc.Tag
import android.nfc.tech.NfcA
import org.spongycastle.crypto.generators.SCrypt
import java.io.IOException
import java.nio.ByteBuffer
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Password-encrypted wallet secret, sized for an NTAG sticker.
 *
 * Layout (version 1): "ORX" 0x01 | logN | r | p | salt[16] | nonce[12] | ciphertext+tag (AES-256-GCM).
 * The key comes from scrypt(password, salt, N = 2^logN, r, p); the header is authenticated as associated data, so
 * nobody can lower the scrypt cost without the decryption failing.
 *
 * Anyone who reads the sticker can try passwords offline: scrypt makes each guess slow and memory hungry, but only
 * a long password keeps the seed safe.
 */
object SeedBox {
    private val MAGIC = byteArrayOf('O'.code.toByte(), 'R'.code.toByte(), 'X'.code.toByte(), 1)
    private const val HEADER = 4 + 3 + 16 + 12
    const val LOG_N = 16
    const val R = 8
    const val P = 1

    class WrongPassword : Exception("Password errata.")
    class NotOurs : Exception("Questo adesivo non contiene un wallet Ortix.")

    fun seal(plain: ByteArray, password: CharArray, logN: Int = LOG_N, random: SecureRandom = SecureRandom()): ByteArray {
        val salt = ByteArray(16).also(random::nextBytes)
        val nonce = ByteArray(12).also(random::nextBytes)
        val header = ByteBuffer.allocate(HEADER).put(MAGIC).put(logN.toByte()).put(R.toByte()).put(P.toByte()).put(salt).put(nonce).array()
        val cipher = cipher(Cipher.ENCRYPT_MODE, key(password, salt, logN, R, P), nonce)
        cipher.updateAAD(header)
        return header + cipher.doFinal(plain)
    }

    fun open(box: ByteArray, password: CharArray): ByteArray {
        if (box.size < HEADER + 16 || !box.copyOfRange(0, 4).contentEquals(MAGIC)) throw NotOurs()
        val logN = box[4].toInt()
        val r = box[5].toInt()
        val p = box[6].toInt()
        if (logN !in 10..20 || r !in 1..16 || p !in 1..4) throw NotOurs()
        val salt = box.copyOfRange(7, 23)
        val nonce = box.copyOfRange(23, HEADER)
        val cipher = cipher(Cipher.DECRYPT_MODE, key(password, salt, logN, r, p), nonce)
        cipher.updateAAD(box.copyOfRange(0, HEADER))
        return try {
            cipher.doFinal(box, HEADER, box.size - HEADER)
        } catch (e: AEADBadTagException) {
            throw WrongPassword()
        }
    }

    private fun key(password: CharArray, salt: ByteArray, logN: Int, r: Int, p: Int): ByteArray {
        val pw = String(password).toByteArray(Charsets.UTF_8)
        try {
            return SCrypt.generate(pw, salt, 1 shl logN, r, p, 32)
        } finally {
            pw.fill(0)
        }
    }

    private fun cipher(mode: Int, key: ByteArray, nonce: ByteArray): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce)) }

    // ---- NTAG 213/215/216 storage: a 2-byte length then the box, from user page 4 ----

    private const val FIRST_PAGE = 4

    /** A sticker problem that trying again will not fix; [message] is for the user. */
    class BadSticker(message: String) : Exception(message)

    /** The pages of a connected NTAG: 4 bytes per write, 16 per read. */
    interface Pages {
        fun read(page: Int): ByteArray
        fun write(page: Int, data: ByteArray)
    }

    /** Runs [block] on [tag] in a single connection. */
    fun <T> connected(tag: Tag, block: (Pages) -> T): T {
        val nfcA = NfcA.get(tag) ?: throw BadSticker("Non è un adesivo NTAG.")
        nfcA.connect()
        try {
            return block(Type2Pages(nfcA::transceive))
        } finally {
            runCatching { nfcA.close() }
        }
    }

    /**
     * Why [tag] cannot be a Type 2 sticker, or null when it can. Android reports MifareUltralight only for NXP chips,
     * so NTAG-compatible ones from other makers show up as plain NfcA: the anticollision answer decides instead.
     */
    fun unsupported(tag: Tag): String? {
        val nfcA = NfcA.get(tag) ?: return "non è un chip NFC-A"
        return unsupported(nfcA.sak.toInt(), nfcA.atqa)
    }

    fun unsupported(sak: Int, atqa: ByteArray): String? = when {
        sak and 0x60 != 0 -> "è una carta con processore, non un adesivo"
        sak and 0x18 != 0 -> "è un MIFARE Classic"
        atqa.size == 2 && atqa[1].toInt() and 0x0f == 0x0c -> "è un chip Topaz (Type 1)"
        else -> null
    }

    /** NFC Forum Type 2 commands (READ, WRITE) over [transceive]; a refused command is an IOException. */
    class Type2Pages(private val transceive: (ByteArray) -> ByteArray) : Pages {
        override fun read(page: Int): ByteArray {
            val answer = transceive(byteArrayOf(0x30, page.toByte()))
            if (answer.size != 16) throw IOException("lettura rifiutata alla pagina $page")
            return answer
        }

        override fun write(page: Int, data: ByteArray) {
            val answer = transceive(byteArrayOf(0xA2.toByte(), page.toByte()) + data)
            if (answer.size != 1 || answer[0].toInt() and 0x0f != ACK) throw IOException("scrittura rifiutata alla pagina $page")
        }

        private companion object {
            const val ACK = 0x0A
        }
    }

    /** Capability container (page 3): E1, version, size / 8, access (0 = writable). */
    private fun container(pages: Pages): ByteArray {
        val cc = pages.read(3)
        if (cc[0] != 0xE1.toByte()) throw BadSticker("Questo adesivo non è formattato NFC Forum Type 2: usa un NTAG215, un NTAG216 o un compatibile.")
        return cc
    }

    private fun capacity(cc: ByteArray) = (cc[2].toInt() and 0xff) * 8

    private fun length(first: ByteArray) = ((first[0].toInt() and 0xff) shl 8) or (first[1].toInt() and 0xff)

    /**
     * Writes [box] and reads it back. The first page, with the length, goes last: a sticker moved away halfway
     * is never mistaken for one that holds a wallet.
     */
    fun write(pages: Pages, box: ByteArray) {
        val cc = container(pages)
        val data = byteArrayOf((box.size shr 8).toByte(), box.size.toByte()) + box
        if (data.size > capacity(cc)) {
            throw BadSticker("Adesivo troppo piccolo: servono ${data.size} byte, ne ha ${capacity(cc)}. Usa un NTAG215 o NTAG216.")
        }
        if (cc[3].toInt() and 0x0f != 0) throw BadSticker("Questo adesivo è bloccato in sola lettura: usane un altro.")
        val padded = data.copyOf((data.size + 3) / 4 * 4)
        pages.write(FIRST_PAGE, ByteArray(4))
        for (i in 4 until padded.size step 4) pages.write(FIRST_PAGE + i / 4, padded.copyOfRange(i, i + 4))
        pages.write(FIRST_PAGE, padded.copyOfRange(0, 4))
        if (!read(pages).contentEquals(box)) throw IOException("Verifica fallita: l'adesivo non contiene ciò che è stato scritto.")
    }

    /** True when the sticker already holds an Ortix wallet, so writing would destroy it. */
    fun holdsWallet(pages: Pages): Boolean {
        val cap = capacity(container(pages))
        val first = pages.read(FIRST_PAGE)
        return length(first) >= HEADER + 16 && length(first) + 2 <= cap && first.copyOfRange(2, 6).contentEquals(MAGIC)
    }

    fun read(pages: Pages): ByteArray {
        val cap = capacity(container(pages))
        val first = pages.read(FIRST_PAGE) // 16 bytes
        val len = length(first)
        if (len < HEADER + 16 || len + 2 > cap) throw NotOurs()
        val out = ByteArray(len + 2)
        var off = 0
        var page = FIRST_PAGE
        while (off < out.size) {
            val chunk = if (page == FIRST_PAGE) first else pages.read(page)
            val n = minOf(16, out.size - off)
            System.arraycopy(chunk, 0, out, off, n)
            off += n
            page += 4
        }
        return out.copyOfRange(2, out.size)
    }
}
