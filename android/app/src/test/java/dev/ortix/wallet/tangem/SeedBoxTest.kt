package dev.ortix.wallet.tangem

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class SeedBoxTest {
    private val secret = """{"v":1,"t":"HDsegwitBech32","s":"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about","d":"m/84'/0'/0'"}"""
        .toByteArray()

    // logN 10 keeps the test fast; the app uses SeedBox.LOG_N
    private fun seal(pw: String) = SeedBox.seal(secret, pw.toCharArray(), logN = 10)

    @Test fun roundTrip() = assertArrayEquals(secret, SeedBox.open(seal("correct horse battery"), "correct horse battery".toCharArray()))

    @Test fun fitsAnNtag215() = assert(seal("x").size + 2 <= 496) { "too big: ${seal("x").size}" }

    @Test fun freshSaltAndNonceEachTime() = assertNotEquals(seal("pw").toList(), seal("pw").toList())

    @Test(expected = SeedBox.WrongPassword::class)
    fun wrongPassword() { SeedBox.open(seal("correct horse battery"), "correct horse batterY".toCharArray()) }

    @Test(expected = SeedBox.WrongPassword::class)
    fun tamperedCiphertext() {
        val box = seal("pw")
        box[box.size - 20] = (box[box.size - 20].toInt() xor 1).toByte()
        SeedBox.open(box, "pw".toCharArray())
    }

    @Test(expected = SeedBox.WrongPassword::class)
    fun loweredScryptCostIsDetected() {
        val box = SeedBox.seal(secret, "pw".toCharArray(), logN = 11)
        box[4] = 10 // header is authenticated: an attacker cannot make guesses cheaper for us
        SeedBox.open(box, "pw".toCharArray())
    }

    @Test(expected = SeedBox.NotOurs::class)
    fun foreignData() { SeedBox.open(ByteArray(80) { 1 }, "pw".toCharArray()) }

    @Test fun headerLayout() {
        val box = seal("pw")
        assertEquals("ORX", String(box.copyOfRange(0, 3)))
        assertEquals(1, box[3].toInt())
        assertEquals(10, box[4].toInt())
        assertEquals(7 + 16 + 12 + secret.size + 16, box.size)
    }

    /** An NTAG in memory; [writesLeft] simulates the user moving it away. */
    private class FakeNtag(sizeByte: Int = 0x3E, access: Int = 0, var writesLeft: Int = Int.MAX_VALUE) : SeedBox.Pages {
        val memory = ByteArray(4 * 231)
        init { byteArrayOf(0xE1.toByte(), 0x10, sizeByte.toByte(), access.toByte()).copyInto(memory, 12) }
        override fun read(page: Int) = memory.copyOfRange(page * 4, page * 4 + 16)
        override fun write(page: Int, data: ByteArray) {
            if (writesLeft-- <= 0) throw java.io.IOException("Transceive failed")
            data.copyInto(memory, page * 4)
        }
    }

    @Test fun writesAndReadsBack() {
        val tag = FakeNtag()
        val box = seal("pw")
        assertEquals(false, SeedBox.holdsWallet(tag))
        SeedBox.write(tag, box)
        assertEquals(true, SeedBox.holdsWallet(tag))
        assertArrayEquals(secret, SeedBox.open(SeedBox.read(tag), "pw".toCharArray()))
    }

    @Test fun stickerMovedAwayCanBeWrittenAgain() {
        val box = seal("pw")
        val total = (box.size + 2 + 3) / 4 + 1
        for (n in 0 until total) {
            val tag = FakeNtag(writesLeft = n)
            assertEquals("Transceive failed", runCatching { SeedBox.write(tag, box) }.exceptionOrNull()?.message)
            assertEquals("after $n writes", false, SeedBox.holdsWallet(tag))
            tag.writesLeft = Int.MAX_VALUE
            SeedBox.write(tag, box)
            assertArrayEquals(box, SeedBox.read(tag))
        }
    }

    @Test(expected = SeedBox.BadSticker::class)
    fun ntag213IsTooSmall() = SeedBox.write(FakeNtag(sizeByte = 0x12), seal("pw"))

    @Test(expected = SeedBox.BadSticker::class)
    fun readOnlySticker() = SeedBox.write(FakeNtag(access = 0x0F), seal("pw"))

    /** A chip that answers raw Type 2 frames, like the NTAG-compatible ones Android shows only as NfcA. */
    private fun rawChip(tag: FakeNtag, ack: Int = 0x0A) = SeedBox.Type2Pages { cmd ->
        val page = cmd[1].toInt() and 0xff
        when (cmd[0]) {
            0x30.toByte() -> tag.read(page)
            0xA2.toByte() -> {
                if (ack == 0x0A) tag.write(page, cmd.copyOfRange(2, 6))
                byteArrayOf(ack.toByte())
            }
            else -> byteArrayOf(0)
        }
    }

    @Test fun compatibleChipOverNfcA() {
        val box = seal("pw")
        val pages = rawChip(FakeNtag())
        SeedBox.write(pages, box)
        assertArrayEquals(box, SeedBox.read(pages))
    }

    @Test(expected = java.io.IOException::class)
    fun refusedWriteIsAnError() = SeedBox.write(rawChip(FakeNtag(), ack = 0), seal("pw"))

    @Test(expected = java.io.IOException::class)
    fun refusedReadIsAnError() { SeedBox.Type2Pages { byteArrayOf(0) }.read(4) }

    @Test fun chipsAcceptedByTheirAnticollisionAnswer() {
        assertEquals(null, SeedBox.unsupported(0x00, byteArrayOf(0x44, 0x00)))
        for (sak in listOf(0x08, 0x18, 0x20)) assertNotEquals(null, SeedBox.unsupported(sak, byteArrayOf(0x44, 0x00)))
        assertNotEquals(null, SeedBox.unsupported(0x00, byteArrayOf(0x00, 0x0C)))
    }
}
