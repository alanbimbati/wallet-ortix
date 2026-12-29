# Manutenzione

Dettagli del codice in `ORTIX.md`; che cosa arriva da BlueWallet in `docs/upstream.md`; ciò che non passa da npm o Gradle in `docs/componenti.json`.

**Compilare** (JDK 21 in `~/Android/jdk-21`, SDK 37, NDK 30.0.16248370, Node 22):
```sh
npx npm@12 ci
cd android && JAVA_HOME=~/Android/jdk-21 ./gradlew :app:assembleRelease -x lint --max-workers=4 -PreactNativeArchitectures=arm64-v8a
```
Servono `android/local.properties` e `android/keystore.properties` (fuori da git). Chiave di firma: `~/.android-keys/walletortix-release.jks`. SHA-256 del certificato: `31ecc6ce…2f9ffc`; se cambia, l'aggiornamento non si installa.

**Provare:**
```sh
npm run lint; npm run unit; (cd android && ./gradlew :app:testDebugUnitTest)
```
Nodo Lightning su regtest: `ORTIX.md`. Aggiornamento dalla versione precedente su emulatore: `tests/upgrade/README.md`, da rifare prima di ogni versione.

**Pubblicare:** alzare `versionCode` e `versionName` in `android/app/build.gradle`, la versione in `package.json` e `package-lock.json`. Salvare in un commit tutto ciò che entra nell'APK: la 8.0.5 era stata compilata con modifiche mai salvate.

**Novità da BlueWallet:** `git fetch origin master; git log 4d2cfabd..origin/master`, poi `git cherry-pick -x <commit>` solo di ciò che serve e una riga in `docs/upstream.md`.

**Punti fragili**
- `files/lnd/` è lo stato dei canali: perderlo significa chiusura forzata e ripristino dalla copia dei canali; rimetterne uno vecchio può far perdere i fondi. Lo cancella solo l'eliminazione del suo portafoglio, dopo il salvataggio della lista.
- Un solo LND per processo e mai lo stesso seme su due telefoni.
- `patches/`: a ogni aggiornamento di una libreria con patch, ricontrollarla (`patches/README.md`).
- Niente Google: le esclusioni in `android/build.gradle` devono restare. Controllo: nessuna classe `com/google/firebase` o `com/google/android/gms` nell'APK.
