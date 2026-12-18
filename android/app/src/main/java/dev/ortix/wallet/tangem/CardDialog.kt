package dev.ortix.wallet.tangem

import android.app.Activity
import android.app.Dialog
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import com.tangem.common.CompletionResult
import com.tangem.common.UserCodeType
import com.tangem.common.core.CompletionCallback
import com.tangem.common.core.Config
import com.tangem.common.core.ProductType
import com.tangem.common.core.TangemError
import com.tangem.common.core.TangemSdkError
import com.tangem.common.extensions.VoidCallback
import com.tangem.common.StringsLocator
import com.tangem.operations.resetcode.ResetCodesViewDelegate
import com.tangem.operations.resetcode.ResetCodesViewState
import com.tangem.Message
import com.tangem.SessionViewDelegate
import com.tangem.ViewDelegateMessage
import com.tangem.WrongValueType
import io.bluewallet.bluewallet.R
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The NFC session sheet, in Ortix style: it tells the user when to bring the card or ring close,
 * asks for the access code, shows the card's security delay and explains errors in Italian.
 */
class CardDialog(private val activity: Activity, private val nfc: NfcManager) : SessionViewDelegate {

    private val ui = Handler(Looper.getMainLooper())
    private val visible = MutableStateFlow(false)
    private var dialog: Dialog? = null
    private var product = ProductType.ANY
    private var subtitle: String? = null

    private lateinit var icon: ImageView
    private lateinit var title: TextView
    private lateinit var body: TextView
    private lateinit var progress: ProgressBar
    private lateinit var code: EditText
    private lateinit var ok: Button
    private lateinit var cancel: Button

    override val viewVisibility: StateFlow<Boolean> = visible
    override val resetCodesViewDelegate: ResetCodesViewDelegate = NoResetCodes()

    private fun thing() = if (product == ProductType.RING) "l'anello" else "la carta"

    private fun ensure() {
        if (dialog != null) return
        val d = Dialog(activity, R.style.Ortix_Sheet)
        d.setContentView(R.layout.ortix_dialog_card)
        d.setCancelable(false)
        d.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.BOTTOM)
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        icon = d.findViewById(R.id.ortixSheetIcon)
        title = d.findViewById(R.id.ortixSheetTitle)
        body = d.findViewById(R.id.ortixSheetBody)
        progress = d.findViewById(R.id.ortixSheetProgress)
        code = d.findViewById(R.id.ortixSheetCode)
        ok = d.findViewById(R.id.ortixSheetOk)
        cancel = d.findViewById(R.id.ortixSheetCancel)
        cancel.setOnClickListener { cancelSession() }
        dialog = d
        d.show()
        visible.value = true
    }

    private fun show(t: String, b: String?, spinning: Boolean, iconRes: Int = R.drawable.ortix_ic_tap) { ui.post {
        if (activity.isFinishing) return@post
        ensure()
        icon.setImageResource(iconRes)
        title.text = t
        body.text = b ?: ""
        body.visibility = if (b.isNullOrEmpty()) View.GONE else View.VISIBLE
        progress.isIndeterminate = true
        progress.visibility = if (spinning) View.VISIBLE else View.GONE
        code.visibility = View.GONE
        ok.visibility = View.GONE
        cancel.visibility = View.VISIBLE
        cancel.text = "Annulla"
        cancel.setOnClickListener { cancelSession() }
    } }

    /**
     * Asks the session to stop. A session that already ended (an error stops it) or that hangs never answers,
     * and the sheet must never stay on screen: it closes by itself shortly after.
     */
    private fun cancelSession() {
        nfc.reader.stopSession(cancelled = true)
        val current = dialog
        ui.postDelayed({ if (dialog === current) close() }, CANCEL_GRACE_MS)
    }

    /** Sheet of a sticker session; without [onCancel] the user cannot interrupt (a write is in progress). */
    fun sticker(t: String, b: String, spinning: Boolean = false, iconRes: Int = R.drawable.ortix_ic_tap, onCancel: (() -> Unit)? = null) {
        show(t, b, spinning, iconRes)
        ui.post {
            if (dialog == null) return@post
            cancel.visibility = if (onCancel == null) View.GONE else View.VISIBLE
            cancel.setOnClickListener { onCancel?.invoke() }
        }
    }

    override fun onSessionStarted(
        cardId: String?, message: ViewDelegateMessage?, enableHowTo: Boolean, iconScanRes: Int?, productType: ProductType,
    ) {
        product = productType
        subtitle = message?.body
        show(
            "Avvicina la carta o l'anello",
            (message?.body?.let { "$it\n\n" } ?: "") + "Appoggialo al centro del retro del telefono e tienilo fermo finché non hai finito.",
            spinning = false,
        )
    }

    override fun onTagConnected() = show("Tieni fermo…", subtitle, spinning = true)

    override fun onTagLost(productType: ProductType) =
        show("Connessione persa", "Riavvicina ${thing()} al telefono: l'operazione riprende da dove si era fermata.", false)

    override fun onSecurityDelay(ms: Int, totalDurationSeconds: Int, productType: ProductType) =
        show("Attesa di sicurezza", "Non allontanare ${thing()}: mancano ${(ms + 999) / 1000} secondi.", true)

    override fun onDelay(total: Int, current: Int, step: Int, productType: ProductType) =
        show("Tieni fermo…", "Operazione in corso (${current * 100 / total.coerceAtLeast(1)}%).", true)

    override fun onWrongCard(wrongValueType: WrongValueType) =
        show("Non è il dispositivo giusto", "Questo wallet appartiene a un'altra carta o a un altro anello. Avvicina quello giusto.", false, R.drawable.ortix_ic_warning)

    /** The session is over: the button only closes the sheet, the app shows what to do next. */
    override fun onError(error: TangemError) {
        show("Qualcosa non va", describe(error), false, R.drawable.ortix_ic_warning)
        ui.post {
            if (dialog == null) return@post
            cancel.text = "Chiudi"
            cancel.setOnClickListener { close() }
        }
    }

    override fun onSessionStopped(message: Message?, onDialogHidden: () -> Unit) {
        show("Fatto", "Puoi allontanare ${thing()}.", false, R.drawable.ortix_ic_done)
        ui.postDelayed({ close(); onDialogHidden() }, 700)
    }

    override fun requestUserCode(
        type: UserCodeType, isFirstAttempt: Boolean, showForgotButton: Boolean, cardId: String?,
        callback: CompletionCallback<String>,
    ) {
        ui.post {
            if (activity.isFinishing) { callback(CompletionResult.Failure(TangemSdkError.UserCancelled())); return@post }
            ensure()
            val isAccess = type == UserCodeType.AccessCode
            icon.setImageResource(R.drawable.ortix_ic_lock)
            title.text = if (isAccess) "Codice di accesso" else "Passcode"
            body.text = if (isFirstAttempt) {
                "È il codice che hai scelto quando hai attivato ${thing()} con l'app Tangem."
            } else {
                "Codice errato: riprova. Dopo vari tentativi sbagliati la carta impone un'attesa sempre più lunga."
            }
            body.visibility = View.VISIBLE
            progress.visibility = View.GONE
            code.text = null
            code.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            code.visibility = View.VISIBLE
            ok.visibility = View.VISIBLE
            code.requestFocus()
            dialog?.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
            var answered = false
            fun answer(r: CompletionResult<String>) {
                if (answered) return
                answered = true
                code.visibility = View.GONE
                ok.visibility = View.GONE
                show("Avvicina di nuovo ${thing()}", null, false)
                callback(r)
            }
            ok.setOnClickListener {
                val v = code.text.toString()
                if (v.isEmpty()) code.error = "Inserisci il codice" else answer(CompletionResult.Success(v))
            }
            code.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_DONE) { ok.performClick(); true } else false }
            cancel.setOnClickListener { answer(CompletionResult.Failure(TangemSdkError.UserCancelled())) }
        }
    }

    override fun requestUserCodeChange(type: UserCodeType, cardId: String?, callback: CompletionCallback<String>) {
        // Changing codes is left to the Tangem app.
        callback(CompletionResult.Failure(TangemSdkError.UserCancelled()))
    }

    override fun setConfig(config: Config) {}

    override fun setMessage(message: ViewDelegateMessage?) {
        subtitle = message?.body
    }

    override fun dismiss() { ui.post { close() } }

    private fun close() {
        dialog?.dismiss()
        dialog = null
        visible.value = false
    }

    override fun attestationDidFail(isDevCard: Boolean, positive: VoidCallback, negative: VoidCallback) {
        ui.post {
            AlertDialog.Builder(activity)
                .setTitle("Autenticità non verificata")
                .setMessage(
                    if (isDevCard) "È una carta di sviluppo: non usarla per conservare fondi veri."
                    else "Il dispositivo non ha superato la verifica di autenticità del produttore.",
                )
                .setPositiveButton("Continua comunque") { _, _ -> positive() }
                .setNegativeButton("Annulla") { _, _ -> negative() }
                .setCancelable(false)
                .show()
        }
    }

    override fun attestationCompletedOffline(positive: VoidCallback, negative: VoidCallback, retry: VoidCallback) = positive()

    override fun attestationCompletedWithWarnings(positive: VoidCallback) = positive()

    private class NoResetCodes : ResetCodesViewDelegate {
        override var stopSessionCallback: VoidCallback = {}
        override val stringsLocator: StringsLocator = object : StringsLocator {
            override fun getString(stringId: StringsLocator.ID, vararg formatArgs: Any, defaultValue: String) = defaultValue
        }
        override fun setState(state: ResetCodesViewState) {}
        override fun hide(callback: VoidCallback) = callback()
        override fun showError(error: TangemError) {}
        override fun showAlert(title: String, message: String, onContinue: VoidCallback) = onContinue()
    }

    companion object {
        private const val CANCEL_GRACE_MS = 1500L

        /** Italian explanation of the errors a user can actually run into. */
        fun describe(error: TangemError): String = when (error) {
            is TangemSdkError.UserCancelled -> "Operazione annullata."
            is TangemSdkError.TagLost -> "Il dispositivo si è allontanato troppo presto. Riprova tenendolo fermo."
            is TangemSdkError.WrongCardNumber, is TangemSdkError.WrongCardType -> "Hai avvicinato un'altra carta o un altro anello."
            is TangemSdkError.AccessCodeRequired, is TangemSdkError.WrongAccessCode -> "Codice di accesso errato."
            is TangemSdkError.AccessCodeCannotBeChanged -> "Questo dispositivo non permette di cambiare il codice, oppure il codice scelto non è ammesso."
            is TangemSdkError.CardVerificationFailed -> "Il dispositivo non ha superato la verifica di autenticità: non usarlo."
            is TangemSdkError.PurgeWalletProhibited -> "Il wallet di questa carta è permanente: non si può cancellare."
            is TangemSdkError.WalletNotFound -> "Su questa carta non c'è il wallet richiesto: avvicina quella giusta."
            is TangemSdkError.ExtendedLengthNotSupported -> "Il chip NFC di questo telefono non supporta i messaggi lunghi richiesti dalla carta."
            is TangemSdkError.NfcFeatureIsUnavailable -> "Questo telefono non ha l'NFC."
            else -> error.customMessage.ifBlank { "Errore ${error.code}" }
        }
    }
}
