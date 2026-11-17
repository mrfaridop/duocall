# DuoCall APK signing secrets — PRIVATE REPO ONLY

⚠️ Ye file sirf is **private** repo me hai. Kabhi repo ko public na karein,
aur isko fork/copy karke kahin public na daalein. Account par 2FA hai — wo bhi
rakhte rahein.

## Keystore
- File: `android/duocall.keystore` (isike saath ye file hai)
- Alias: `duocall`
- Store password: `DuoCall2026!SecureKey`
- Key password: `DuoCall2026!SecureKey`
- Cert SHA-256: `240a79a6e336fddea9509a5ddebae531c164a7d61893c49bacc37f23b8c8c7d1`
- Banaya gaya: 17 Nov 2026 (v1.4.31 se)

## Restore / future build
1. `android/duocall.keystore` ko wahi rakho (ye file repo me hai).
2. `DUOCALL_KS_PASS='DuoCall2026!SecureKey'` export karo.
3. `bash android/build.sh` chalao → same signature wali APK banegi.

## Phone dobara format ho jaye to
Koi action nahi — naya APK isi key se build karke fresh phone par seedha install
karo. Purana app nahi hoga to signature conflict nahi hota.

## ⚠️ Future APK update (already installed phone par)
Agar kisi phone par purana DuoCall installed hai, to naya APK tabhi install hogi
jab signature same ho. Is keystore ka use karte rahein — warna uninstall karna padega.

## Telegram bot token
Token alag se `android/telegram.properties` (git-ignored) me hai — yahan nahi likha.
Agar workspace chala jaye to token dobara setting se daalna padega ya is repo me
add karna padega (aapki approval se).
