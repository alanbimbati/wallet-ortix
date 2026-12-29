package dev.ortix.wallet

import io.bluewallet.bluewallet.BitcoinPriceWidget.Companion.updatedAt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.GregorianCalendar
import java.util.Locale

class PriceTimeTest {
    private fun at(day: Int, hour: Int) = GregorianCalendar(2026, 11, day, hour, 5).timeInMillis

    @Test
    fun `the price keeps the time it was fetched, with the date once it is not of today`() {
        Locale.setDefault(Locale.US)
        assertEquals("09:05 AM", updatedAt(at(28, 9), now = at(28, 18)))
        assertEquals("27 Dec, 09:05 AM", updatedAt(at(27, 9), now = at(28, 9)))
    }

    @Test
    fun `a price stored without its time is not dated`() = assertNull(updatedAt(0))
}
