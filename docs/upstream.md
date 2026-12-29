# BlueWallet: base e correzioni riportate

Remoto `origin` = BlueWallet/BlueWallet, in sola lettura. **Base: `4d2cfabd`** (merge #9187). Controllato fino a `aa6a8f6b5` (25 dicembre 2026).

## Riportate

| BlueWallet | Che cosa | In |
|---|---|---|
| `7f48ee94` | «Clear Cache on Next Launch» cancellava anche `files/`: nodo Lightning, copia dei canali, swap Ark | 8.0.6 |
| `af3dd1bb` (merge `bfe22643`) | chiave multisig da QR con più conti: era rifiutata | 8.0.7 |
| `da76f209` | multisig: un solo tipo di script per volta, `Format` vince su `Derivation` | 8.0.7 |
| `7ac74498` | rifiuta i descrittori Taproot con alberi di script, che mostravano indirizzi sbagliati | 8.0.7 |
| `51bf3bdc` | SHA-256 della distribuzione Gradle | 8.0.7 |
| `e4a044c3` | versione fissa di tsbackgroundfetch | 8.0.7 |
| `47e091b7` | patch-package fissato, non più scaricato con npx (adattata: resta `fetch-lnd`) | 8.0.7 |

La parte che cancella sta ora in `LaunchCleanup.kt`, provata da `LaunchCleanupTest`. Se upstream tocca di nuovo `clearFilesIfNeeded`, tenere la nostra.

`3bbba2cc` corregge una prova che arriva con `c438cc27`, non riportata: qui non serve.

## Issue 9233, oltre a ciò che ha fatto BlueWallet

Dal lavoro nel workspace `import-and-restore-silently-give-wrong-addresses`, ridotto (`class/descriptor-import.ts`). Alla lettura di un multisig o di un descrittore:

- codice di controllo sbagliato, ramo diverso da 0/1 o una chiave illeggibile: errore, prima usciva un portafoglio con altri indirizzi;
- passphrase che contiene « - »: prima al ripristino se ne perdeva una parte.

Non presi: il rifiuto delle origini senza parentesi (formati che oggi si leggono), l'errore al posto di «non valido» nei portafogli in sola lettura (rompeva l'importazione) e l'esportazione cambiata. I portafogli già salvati non passano da qui.

## Multisig: dalla 8.0.5 alla 8.0.7

Confrontate le due versioni della classe su 36 casi (4 derivazioni con e senza passphrase, 4 formati per 3 derivazioni): **ogni multisig salvato si riapre con gli stessi indirizzi.**

Cambia solo il ripristino da file, quando formato e derivazione si contraddicono:

- `P2WSH` con `m/48'/0'/0'/1'`: la 8.0.5 mostrava indirizzi `3…`, la 8.0.7 `bc1q…`, come dice il formato;
- `P2SH-P2WSH` con `m/48'/0'/0'/2'`: la copia fatta dalla 8.0.5 dice `P2WSH` e si ripristina con altri indirizzi, già nella 8.0.5;
- `P2SH` con una derivazione `m/48'`: la 8.0.5 ignorava il formato, la 8.0.7 lo segue.

Chi ha un multisig così, importato da file, prima di togliere l'app confronti il primo indirizzo della copia ripristinata. I multisig creati nell'app non hanno questo problema.

## Lasciate fuori

| BlueWallet | Che cosa | Perché |
|---|---|---|
| `aa6a8f6b` | riconosce electrs con `/` nella versione | compatibilità, da valutare |
| `9e98b029` | React Native 0.88.2 | compatibilità: salto a parte, con le sue prove |
| `57550c3a`, `17b03e54` | controlli al posto di asserzioni nelle transazioni | altro: stesso risultato, tocca la firma |
| `bf07ea73`, `6a4b830b` | codice doppio o inutilizzato tolto | altro |
| `a06ddb6e` | navigazione dello scanner QR riscritta (75 file) | altro |
| `c438cc27` | finestre native sopra i modali | altro, soprattutto iOS |
| `58444e98` | tocco su una notifica push | altro: qui le push sono spente |
| `b49367ce`, `ed7eda9d` | menu dello stato della transazione, pulsanti dell'intestazione | altro |
| `0b588c47`, `fbea2430`, `9797e8ca`, `c9f24404`, `4a0ea2cc` e i merge | versione, CI, macOS, documenti | altro |
