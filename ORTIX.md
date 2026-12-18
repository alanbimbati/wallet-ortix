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

**Lightning node on the phone** (`class/wallets/lightning-node-wallet.ts`, `blue_modules/ortix-lnd.ts`). Add wallet → **Lightning** runs a real LND (0.21.2, neutrino) inside the app, through `react-native-turbo-lnd`.
- **Start:** by itself when the app opens, if the wallet exists. The first start downloads the block headers (~110 MB, SHA-256 pinned in the code; from peers if the site is down); later starts take a few seconds. The app downloads the files, not LND: LND would use Android's temporary directory, where apps cannot write.
- **Channels** (wallet → Channels): pick a suggested node or paste/scan `key@address:port`, type the amount. If the node has no money, the app shows what to deposit and opens the channel when the deposit confirms. Channels are private (not announced).
- **Smallest channel:** nodes do not publish it. "Smallest channel accepted" starts an opening with the peer and cancels it before any money moves: the refusal carries the minimum. The same check runs before a deposit is asked for.
- **Peers behind Tor drop often** between the connection and the opening. LND then says "is not online" or "unable to send funding request", both before anything reached the peer: the app connects again, up to 6 times.
- **Not usable yet** (wallet screen, with an "i"): the money on-chain in the node or in channels opening or closing. The "i" opens `LightningInfo.tsx`: explanation and links to the Ortix articles.
- **Money on its way** is listed under the balance: deposit, channel opening, channel closing, on-chain funds. Neutrino reads blocks only, so an unconfirmed deposit comes from the app's Electrum server (not with Tor only: the address would leave Tor).
- **On-chain transaction:** tapping a channel that is opening or closing (in Channels, or its line under the balance) opens its transaction in the block explorer from the settings. For an open channel it is a button in the channel's dialog.
- **Receiving** needs room in the channels, which comes from spending. There is no LSP selling inbound liquidity.
- **Limits:** one node per phone and per app start. The node lives only while the app does: no background service, no watchtower. We ask peers for a 1008-block (one week) delay, which is the time to come online if a peer publishes an old state; some accept less.
- **Backup:** the 24 words (aezeed, LND's format) recover the on-chain funds; the channel funds also need the backup file (next point). The same seed must never run on two devices.
- **Channel backup** (Channels → Channel backup; `ChannelBackup.kt`). It only lists the channels and LND encrypts it with a key from the 24 words, so alone it is worth nothing to a thief.
  - Phone: written to `Download/Wallet Ortix/` when a channel starts opening or closes.
  - Google Drive (or any app of Android's file picker, such as Nextcloud): the user creates the file once with the picker (`ACTION_CREATE_DOCUMENT`, persisted permission, `CloudCopy` in `ChannelBackup.kt`). Every new backup is written there too and read back to check it; Drive uploads it, also later if offline. A failed write is shown in the backup screen and tried again by the daily job. No Google library, no login. Deleting the wallet unlinks the file, so another wallet never writes over it.
  - Telegram, once a day even with the app closed (WorkManager): the user adds @OrtixifyBot to a channel and pastes `/backup <sha256 of a random token>`; the app then uploads the file to the bot's onion service with the token. The bot's side is `wallet_backup.py` in the OrtixifyBot folder. The onion address is in `blue_modules/ortix-node.ts`, its key in `~/.android-keys/walletortix-backup-onion/`: losing the key means releasing a new app.
- **Tor** (`TorRunner.kt`, tor-android): always runs next to the node, so `.onion` peers (Barattolo is in the list) just work. The rest goes out directly, unless "Everything through Tor" is on: it applies at the next start, and then the node does not start without Tor.
  - LND asks for fee estimates outside Tor whatever its settings. With Tor only, it asks a local relay (`TorFetch.kt`), which uses mempool.space's onion service.
  - The switch covers the node only: Electrum, exchange rates and the rest of the app stay outside Tor.
  - tor-android needs compileSdk 37.2, set for the app module only. The APK (arm64) is ~74 MB.
- **Bigger channel:** LND has no splicing. A second channel to the same node does it: the payments larger than one channel are split over both (multi-part, tested on regtest).
- **Restore:** a new phone restores the wallet from the 24 words, then Channels → Channel backup → Restore, with the file from Drive, Telegram or Download. LND restores the channels one at a time and drops the connection to the peer for each, so with two channels to the same node the peer heard only of the first: `askRestoredPeers` connects again once all are in (and at every app start), using the address of the suggested nodes or the one in the graph. A custom node that is not announced gets it only from LND's own reconnection at the next start.
- **Closing:** the fee cap is raised from LND's default, or a peer with a higher fee estimate blocks the closing.
- **Payment results** are read from the stream and from LND's payment list, so a payment never ends without an answer.
- **Test on regtest** (real LND, needs Docker and the Linux library of the same release):
  ```sh
  ./tests/integration/helpers/lnd-regtest.sh
  export ORTIX_LIBLND=/path/to/liblnd.so
  npx jest tests/integration/ortix-lnd.test          # no --flags: LND reads the process arguments
  npx jest tests/integration/ortix-lnd-restore       # afterwards: recovery on a new phone
  ./tests/integration/helpers/lnd-regtest.sh down
  ```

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

Il bot accetta file fino a 50 MB: compila solo arm64 (`./gradlew :app:assembleRelease -x lint -PreactNativeArchitectures=arm64-v8a`, ~45 MB). Dal nodo LND interno in poi l'APK arm64 è ~74 MB e non passa più dal bot.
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
