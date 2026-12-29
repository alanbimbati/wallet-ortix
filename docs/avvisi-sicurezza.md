# Avvisi di sicurezza, controllo del 27 dicembre 2026

Fonte: OSV, sulle versioni di `package-lock.json` e di Gradle. «Nell'APK» è verificato nel bundle e nei dex della 8.0.5.

| Componente | Nell'APK | La parte difettosa si raggiunge? | Fatto |
|---|---|---|---|
| domutils 3.2.2, css-what 6.1.0 (CPU, stack) | no | no: solo `react-native-svg/css`, mai importato | nulla |
| valibot 0.37.0 (via silent-payments) e 1.5.0 | sì | no: i difetti sono in `emoji()` e `flatten()`, che bip32, ecpair e bitcoinjs-lib non chiamano. La 1.5.0 è già corretta | nulla |
| ws 6, 7, 8 (memoria) | no | no: strumenti di sviluppo; nell'app c'è il WebSocket del sistema | nulla |
| elliptic 6.6.1 (GHSA-848j, firme sbagliate) | sì | la libreria firma i **messaggi** (`bitcoinjs-message`) e legge le fatture (`bolt11`), mai le transazioni. Il difetto nasce dal taglio del nonce quando la curva non è multipla di 8 bit: secp256k1 è di 256. Prova: 20.516 firme uguali a quelle di noble, 181 con nonce che inizia per zero | nulla: non esiste una versione corretta |
| eddsa 0.3.0 (firme malleabili) | sì, con Tangem | verifica le firme della carta. Una firma modificata resta valida per lo stesso messaggio: non permette di falsificarne una, e nessuna firma fa da identificativo | nulla: nessuna versione corretta |
| org.json 20240303 (CPU) | no: nessuna classe nei dex, si usa quella di Android | no | nulla |
| react-native-blue-crypto (MAL-2024-10277) | sì | omonimo su npm. Il nostro è identico, file per file, a `BlueWallet/react-native-blue-crypto@3cb5442` | nulla |
| semver, terser, fast-xml-parser | no | solo compilazione | nulla |
| LND 0.21.2 | sì | la 0.21.6 spegne MPTCP per CVE-2026-98432 (kernel Linux): l'attacco noto richiede una porta MPTCP in ascolto. Qui `--nolisten --norest`; sull'emulatore l'app ascolta solo su due porte di 127.0.0.1 | passare a una liblnd ≥ 0.21.6 quando react-native-turbo-lnd la pubblica: oggi l'ultima è 0.0.23, quella in uso |

## Servizi remoti

Controllati solo gli indirizzi nel codice e gli avvisi pubblici, senza interrogare i server: **le versioni in uso sui server non sono verificate.**

- **Electrum** (BlueWallet, Foundation, lu.ke, ACINQ, o quello scelto): vede gli indirizzi e può tacere o ritardare, non può spendere. I widget Android accettano qualsiasi certificato: decisione ad Alan.
- **mempool.space, block-dn.org**: commissioni e intestazioni per il nodo; le intestazioni le ricontrolla LND.
- **Copia dei canali** (indirizzo .onion in `ortix-node.ts`) : riceve la copia cifrata da LND.
- **Arkade, LNDHub**: solo per i portafogli che li usano; un LNDHub ha in custodia i fondi.
- **Cambi** (Coinbase, Kraken, CoinGecko e altri): solo prezzi.
- **groundcontrol.bluewallet.io** (push): spento in questa versione.

### Avvisi pubblici sui programmi dei server

Cercati su GitHub e OSV il 27 dicembre 2026:

- **electrs, Fulcrum, ElectrumX, mempool, arkd, GroundControl, LndHub**: nessun avviso pubblicato. Non vuol dire nessun difetto: LndHub non esce dal 2021.
- **LND**: tutti gli avvisi elencati sono corretti entro la 0.17.0. Un nodo o un LNDHub propri vanno tenuti almeno lì, meglio alla 0.21.6 o successiva.
- **block-dn**: nessun archivio trovato con quel nome, avvisi non controllati.
