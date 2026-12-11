# Releasing to the Solana dApp Store

What it takes to turn this repository into a listed app. Nothing here has been
done yet: there is no publisher account, no App NFT and no release keystore.
The first three steps create things that cannot be replaced, so they are yours
to do by hand.

The store takes an APK, never an `.aab`. Submissions go to human review.

## 1. A release keystore (once, permanent)

Every update must be signed with the key that signed the release before it. A
lost keystore ends the listing's update path; a leaked one lets someone else
ship as you. Keep it outside this repository, and back it up with both
passwords somewhere durable.

```sh
mkdir -p ~/.keystores
keytool -genkey -v -keystore ~/.keystores/telemetry.keystore -alias telemetry \
  -keyalg RSA -keysize 2048 -validity 10000
```

Tell Gradle where it is, in `~/.gradle/gradle.properties` (the one in your home
directory, not `android/gradle.properties`):

```properties
dappKeystorePath=/home/you/.keystores/telemetry.keystore
dappKeystorePwd=...
dappKeyPwd=...
```

The same three can come from the environment instead, as `DAPP_KEYSTORE_PATH`,
`DAPP_KEYSTORE_PWD` and `DAPP_KEY_PWD`. `mobile/plugins/with-release-signing.js`
wires them into the release build on every prebuild.

If you build with EAS in the cloud instead, EAS holds the keystore and none of
the above applies; download the artifact and still run the check in step 4.

## 2. A publisher keypair (once, permanent)

The App NFT lives in the publisher wallet. Generate the keypair yourself, in a
terminal whose output is not being recorded, and keep the file with the
keystore:

```sh
solana-keygen new --silent --outfile ~/.config/solana/telemetry-publisher.json
```

## 3. The listing (once)

Import that keypair into a wallet, fund it (the portal quotes the amount, about
0.2 SOL at the time of writing), and register at
<https://publish.solanamobile.com>. Create the listing and mint its App NFT; a
listing without an App NFT looks complete and then fails at publish. Then
create an API key under Dashboard, Settings, API keys.

The package name on the listing must be `fun.telemetry.monitor`, the one in
`mobile/app.config.ts`.

Listing text you can start from:

- **Name:** Telemetry
- **Short description:** A bedside monitor for your wallet. Liquidity, order flow and price alarms that wake you, with the exit one tap away.
- **Description:** Telemetry puts the tokens you hold on a monitor and watches more than price: the money in each token's pool, who is buying and selling, and how concentrated its holders are. When liquidity is pulled or a price collapses on heavy selling, a HIGH alarm takes over the lock screen and keeps sounding until you answer it. From the alarm you can review a swap to USDC and sign it in your own wallet. Alarms come in three priorities with a delay so brief blips stay quiet, every limit can be tuned per token, and a burden report shows which alarms were worth the interruption. Telemetry never holds your keys or tokens. On-chain data provided by GeckoTerminal.
- **Privacy policy:** [privacy.md](privacy.md), which needs a public URL (the repository's rendered copy is enough).
- **Icon:** `mobile/assets/images/icon.png` (1024 x 1024).
- **Banner and feature graphic:** `docs/store/banner-1200x600.png` and `docs/store/feature-1200x1200.png`.
- **Screenshots:** `docs/store/screens/`, taken on an Android 15 emulator at 1080 x 2400. Retake them on a phone before publishing if you can.

## 4. Build, verify, publish (every release)

```sh
cd mobile
EXPO_PUBLIC_API_URL=https://<your-server> npx expo prebuild -p android --clean
(cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a)

APK=android/app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME"/build-tools/37.0.0/apksigner verify --print-certs "$APK"
```

Read the certificate name that prints. `CN=Android Debug` means the keystore
was not picked up and this APK must not be published.

Check that no key travelled with it:

```sh
unzip -p "$APK" | strings | grep -iE 'CG-[A-Za-z0-9]{8,}|x-cg-pro-api-key|api[_-]?key'
```

Then publish (CLI 1.0.1 or newer):

```sh
export DAPP_STORE_API_KEY=...   # from the portal; better sourced from a secrets manager than typed
npx @solana-mobile/dapp-store-cli@latest \
  --apk-file "$APK" \
  --keypair ~/.config/solana/telemetry-publisher.json \
  --whats-new "Initial release"
```

## Updates

Raise both `version` and `android.versionCode` in `mobile/app.config.ts`
(prebuild regenerates `build.gradle`, so editing it there is lost), sign with
the same keystore, and compare the SHA-256 that `apksigner` prints against the
previous release before uploading.

## Minification

The release build ships unminified on purpose (`enableMinifyInReleaseBuilds:
false` in `app.config.ts`). R8 can strip classes that Mobile Wallet Adapter and
the notification library reach by name, and the failure only shows on a phone,
as a wallet that will not connect or an alarm that will not sound. Turn it on
only together with keep rules, and only after a minified build has passed the
wallet and locked-screen alarm tests on a device.
