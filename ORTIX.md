# Wallet Ortix

Personal fork of [BlueWallet](https://github.com/BlueWallet/BlueWallet) (MIT) with NFC wallets. Android only for the NFC parts.
Published on Zapstore as `dev.ortix.wallet` (first submitted 16 December 2026, see "Zapstore").

## What it adds

**Tangem NFC wallet** (green, `class/wallets/tangem-wallet.ts`). It is a BlueWallet HD wallet whose keys stay in a Tangem card or ring.
- **Adding it:** Add wallet → **NFC**. Choose the address type (BIP84 `bc1q…`, BIP49 `3…`, BIP44 `1…`), the account and any custom path.
- **How addresses work:** the card derives the account xpub; BlueWallet's watch-only code then handles addresses, balance, coin control and fees.
- **Signing:** one NFC tap for the whole transaction. All sighashes are collected first, then signed grouped by path in a single session. Each signature is verified before finalizing.
- **One wallet per key:** each card or ring with its own key is a separate wallet. Cards backed up together share the key, so they are the same wallet.
- **Empty card:** you can create the key on the chip (no backup possible). Or create a normal wallet and move its seed to the card (see below).
- **Taproot:** not possible on Tangem. The card signs ECDSA with an untweaked key.

**NFC + password wallet** (dark green, `class/wallets/nfc-seed-wallet.ts`). Wallet details → **Move seed to NFC**:
- **Sticker + password:**
  1. Confirm you have a backup.
  2. Enter the password twice.
  3. The wallet secret is written to an NTAG215/216 sticker (or a compatible chip: plain Type 2 commands over NfcA, since Android reports MifareUltralight only for NXP chips), encrypted with scrypt (N=2^16, r=8, p=1) + AES-256-GCM, with an authenticated header (`SeedBox.kt`).
  4. The sticker is read back and checked. Encryption happens before the tap, so the sticker only has to stay for the write; the phone vibrates when it sees it, when contact is lost (tap again, it restarts) and when it is done.
  5. The wallet is replaced by its watch-only twin.

  To send, you type the password and tap the sticker. The original wallet is rebuilt in memory and signs with BlueWallet's code, so every single-sig BIP39/SLIP39 type works, taproot included.
- **New Tangem card:** BIP39 BIP84/49/44 wallets without a passphrase. The seed is imported into an empty card that allows it, and the card must derive the same xpub.

**Same functions as a hot wallet, signed by tapping** (`helpers/ortix-nfc-send.ts`). One signer, `signNfcInputs`, signs the inputs of any PSBT that belong to the wallet (recognized by fingerprint or address):

| Function | Tangem card/ring | Sticker + password |
|---|---|---|
| Send, batch, send max, coin control | yes | yes |
| RBF bump / cancel, CPFP (BIP84, as in BlueWallet) | yes | yes |
| Sign / verify message | yes | yes (not taproot, as in BlueWallet) |
| Sign a PSBT | yes | yes (not taproot) |
| Payjoin (BIP84) | yes, second tap for the receiver's proposal | yes, second password + tap |
| Addresses, xpub/descriptor | yes | yes |
| Send to silent payment addresses | no: needs the private key (ECDH) | yes |
| LNURL-auth | no: needs a private key | yes |
| BIP47 payment codes | no | no: receiving needs the private key on the phone at every sync |

Payjoin: cancelling the second tap still pays, with the original transaction (already signed and sent to the receiver).

**Native module** (`android/app/src/main/java/dev/ortix/wallet/tangem`):
- **Tangem core:** the MIT revision of the Tangem SDK core (`app/libs/tangem-core-mit-3f3599b.jar`, built from the source in `tangem-core/`).
- **Attestation:** offline, so it makes no calls to Tangem.
- **UI:** the NFC sheet is in Italian.
- **Stickers:** the Tangem reader passes NTAG stickers on to the sticker handler.

**Branding and privacy:**
- **Identity:** app name "Wallet Ortix", applicationId `dev.ortix.wallet`.
- **Third-party services:** the Firebase/Google Services plugin is not applied. Bugsnag (crash reports) is removed: no library, no API key. There is no analytics of any kind, so the "Disable Analytics" switch is gone too. Push registration with BlueWallet's servers is off. The app still talks to the Electrum server, the exchange-rate provider and the services the user opens (Lightning/Ark, block explorer).

## Build
```sh
npx npm@12 install
cd android && ./gradlew :app:assembleRelease :app:testDebugUnitTest
npx jest tests/unit/ortix-nfc-wallets.test.ts
```
Signing: `android/keystore.properties` (ignored by git) points to `~/.android-keys/walletortix-release.jks`.
NDK: the build uses the installed 30.0.16248370 (upstream uses 28.2).

## Licences
- BlueWallet: MIT.
- Tangem SDK: MIT up to `3f3599b` (8 July 2025), proprietary afterwards. Only the MIT revision is used.
- Personal use only until 16 December 2026, then submitted to Zapstore at the user's request.

## Zapstore
Listing: `zapstore.yaml` + `zapstore/` (icon, screenshots from an emulator). Raise `versionCode` in `android/app/build.gradle` for every release, build arm64, then from the repo root:
```sh
zsp-pub ~/.android-keys/walletortix-release.jks walletortix ~/.android-keys/walletortix-release.properties
```
The Nostr signer app must be reachable. Source: https://github.com/alanbimbati/wallet-ortix (git remote `ortix`; `origin` is upstream BlueWallet).

## Build per Telegram

Il bot accetta file fino a 50 MB: compila solo arm64 (`./gradlew :app:assembleRelease -x lint -PreactNativeArchitectures=arm64-v8a`, ~45 MB).
`enableBundleCompression = true` in `android/app/build.gradle` comprime il bundle JS (13,7 → 5,8 MB).

## Sovrascrittura e icona

- Scrivere su un chip che ha già un wallet non sovrascrive mai al primo tocco: il nativo risponde `E_NOT_EMPTY` (userInfo `tagId` o `cardId`/`backupCards`), l'app chiede conferma e riprova solo su quel chip. Su Tangem il vecchio wallet viene cancellato con `PurgeWalletCommand` (le carte di backup collegate lo tengono).
- Icona: sorgente in `ortix-icon/icon.svg` (adaptive: `drawable/ortix_launcher_*`, PNG legacy generati con Inkscape).

## Niente Firebase / push

Il fork compila senza `google-services.json`, quindi senza notifiche push su Android:
- `isNotificationsCapable` è falso su Android (nessuna richiesta di permessi, nessun indirizzo inviato al server push di BlueWallet);
- la patch di `react-native-notifications` salta `FcmToken.refreshToken()` se Firebase non è inizializzato (prima crashava l'app, ad esempio aprendo Ricevi).

## Marchio e acquisto

- Compra / Vendi aprono https://barattolo.store/p2p (scambio P2P di Barattolo); nessun indirizzo viene inviato. Prima era MoonPay.
- Logo Wallet Ortix in `img/qr-code*.png` (centro del QR) e `img/icon*.png` (schermata di sblocco), generati da `ortix-icon/icon.svg`.
- Accenti verdi Ortix al posto del blu BlueWallet: `components/themes.ts`, gradiente del QR, `res/values*/colors.xml`.
- Segmented control: l'etichetta selezionata ora è bianca sul colore di accento (prima era invisibile).
- About: logo Wallet Ortix, link a ortix.vercel.app e al GitHub di BlueWallet (upstream); tolti "Lascia una recensione" (puntava allo store di BlueWallet) e i social di BlueWallet.
- Testi: "BlueWallet" → "Wallet Ortix" dove indica l'app (en/it). Chiavi `about_review` e `about_sm_telegram` rimosse da tutte le lingue.
- Niente GroundControl: `majorTomToGroundControl` esce subito senza push; voce Notifiche nascosta in Impostazioni › Rete su Android.
