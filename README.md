<p align="center">
  <img src="docs/media/banner.png" alt="Telemetry: a bedside monitor for every token in your wallet. Two Android screens: the monitor with three tokens, and a full-screen HIGH priority Liquidity arrest alarm." width="100%">
</p>

<p align="center">
  <a href="https://github.com/0xNoramiya/telemetry/actions/workflows/ci.yml"><img src="https://github.com/0xNoramiya/telemetry/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/platform-Android-0B5F52" alt="Platform: Android">
  <img src="https://img.shields.io/badge/Solana-Seeker-161A1A" alt="Solana Seeker">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-46504D" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://github.com/0xNoramiya/telemetry/releases/latest"><b>Download the APK</b></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://youtu.be/qfuI82gEpCI"><b>Watch the demo (2:51)</b></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://telemetry-monitor-xi.vercel.app"><b>Website</b></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="docs/alarms.md"><b>The ten alarms</b></a>
</p>

# Telemetry

Your tokens trade all night and nothing is watching them. Telemetry is an
Android app that admits each token in your wallet to a "bed", streams its
vitals from the CoinGecko on-chain API, and raises alarms the way a hospital
monitor does. A quiet note for small things. A HIGH alarm for a pool being
drained, loud enough to wake you, that keeps sounding until you answer it. The
way out, a swap to USDC that you sign in your own wallet, is on the alarm.

Built for the Long Tail hackathon (CoinGecko API x Superteam), Seeker Mobile
Apps track. Everything here was written from 1 December 2026.

On-chain data provided by GeckoTerminal. Powered by [CoinGecko API](https://www.coingecko.com/en/api).

## What it does at 2 a.m.

<table>
<tr>
<td width="300" valign="top">
<img src="docs/media/high-alarm-wakes-phone.gif" alt="The locked Android emulator wakes: the monitor appears with a sounding MAXING liquidity arrest, then the full-screen HIGH priority alarm with its evidence." width="280">
</td>
<td valign="top">

On 10 December 2026 the Sentinel recorder caught a token called MAXING falling
apart. The recording is in this repository and the app can replay it.

**17:53 UTC.** The price is down 51% in 40 seconds. Telemetry raises a MEDIUM
alarm, *Haemorrhage*, as a heads-up notification.

**17:56 UTC.** The main pool's liquidity drops from $25.6K to $11.3K, 56% gone
in four minutes. Telemetry raises a HIGH alarm, *Liquidity arrest*. The phone
is locked and asleep. The alarm turns the screen on, opens over the lock
screen and loops its tone until someone presses Acknowledge.

The animation is that moment, recorded from the emulator screen, uncut and at real speed.
Everything in it is labelled REPLAY because it happened earlier, not now.

</td>
</tr>
</table>

## Screens

<p align="center">
  <img src="docs/media/screens.jpg" alt="Six screens of the app: Monitor, HIGH alarm, Bedside, Alarm limits, Can this phone wake you, and Welcome." width="100%">
</p>

## Why a hospital monitor

Hospitals worked out long ago how to watch many patients with few people, and
how to keep alarms from turning into noise. Telemetry borrows the parts that
carry over:

- **Priorities you can hear.** HIGH, MEDIUM and LOW each have their own tone,
  colour and mark (`!!!`, `!!`, `!`). TECHNICAL (`?`) means the monitor has lost
  its data, so it never shows old numbers as if they were live.
- **A delay before firing.** Every alarm has to hold for a set time, so a
  one-tick spike never wakes anyone.
- **Latching.** A HIGH alarm stays up after the condition clears, until
  someone has seen it.
- **Escalation.** A MEDIUM alarm that is ignored for 10 minutes while getting
  worse becomes HIGH.
- **Alarm burden.** A report of how often each alarm fired and how often you
  acted on it, with a suggestion to loosen the ones that only made noise.

Telemetry is not a medical device and claims no compliance with IEC 60601-1-8
or any other standard. The limits are starting defaults, not validated
thresholds and not financial advice.

## How it works

```mermaid
flowchart LR
  WS["CoinGecko on-chain WebSocket"] --> S
  REST["CoinGecko on-chain REST"] --> S
  RPC["Solana RPC (balances)"] --> S
  JUP["Jupiter Swap API (exit)"] --> S
  S["Telemetry server<br/>alarm engine, holds every key"] -- "live socket while open" --> A["Android app"]
  S -- "FCM data push when closed" --> A
  A -- "Mobile Wallet Adapter: sign in, sign the swap" --> W["Wallet on the phone"]
```

The app holds no API key of any kind. It knows one address, the server's, and
sends it a session token. CoinGecko, Jupiter, the RPC node and Firebase admin
are all called from the server.

The rules engine runs only on the server. The app draws what the server sends
and plays the alarm it is handed. `server/src/protocol.ts` is the contract
between them, and `scripts/sync-protocol.sh` copies it into the app.

[docs/architecture.md](docs/architecture.md) goes module by module.

## CoinGecko API usage

Every number on screen carries its source. Open a bed and tap "Data sources"
to see the channel or endpoint behind each one, and how old it is.

### On-chain WebSocket (`wss://stream.coingecko.com/v1`)

| Channel | Used for |
| --- | --- |
| G1 `OnchainSimpleTokenPrice` | Price, pool reserve and total reserve for every admitted token. Drives the price and liquidity traces and the liquidity arrest, crash, haemorrhage and drift alarms. |
| G5 `OnchainPoolStats` | Buys, sells, unique buyers and sellers, and volume over 5 and 15 minutes for each token's monitored pool. Drives the order flow trace, the sell pressure alarm, and the selling condition of the crash alarm. |
| G2 `OnchainTrade` | Individual trades in the monitored pool, matched against watched insider wallets. Drives the insider dump alarm (Seeker tier). |
| G4 `OnchainNewToken` | Launchpad graduations, used by the Sentinel recorder to find new pools worth recording. |

### On-chain REST (`https://pro-api.coingecko.com/api/v3`)

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools` | Prices a wallet's holdings, finds each token's listed pool, and is the fallback check when a stream goes quiet. |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Picks the pool to monitor when the first one listed is drained or trades another token against this one. Only called in that case. |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | The reserve of a pool picked that way, once a minute, because the price stream reports a different pool. |
| `GET /onchain/networks/solana/tokens/{address}/info` | Mint and freeze authority, honeypot flag, GT score, holder distribution and the developer wallet. Drives the security change and concentration alarms. |
| `GET /onchain/networks/solana/tokens/{address}/top_holders?holders=40` | The top holders, which become the insider watch list. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | Minute closes to backfill a bed's price history at admission, so the one-hour alarms work from the first minute. |
| `GET /onchain/networks/solana/trending_pools?duration=5m` | Candidates for the Sentinel recorder. |

The WebSocket bills 0.1 credit per message. A credit governor
(`server/src/stream/governor.ts`) counts every message and REST call against a
daily budget, sheds the trade channel first when the budget runs low, and
reports usage at `GET /admin/credits`.

## The alarms

Ten alarms in four priorities. The full table, with defaults and the data
behind each, is in [docs/alarms.md](docs/alarms.md).

| Priority | Alarms | What the phone does |
| --- | --- | --- |
| HIGH `!!!` | Liquidity arrest, insider dump, crash | Full screen over the lock screen. The tone loops until answered, and the alarm stays up after the condition clears until someone acknowledges it. |
| MEDIUM `!!` | Haemorrhage, sell pressure, security change, concentration rising | Heads-up notification, three pulses. Escalates to HIGH if ignored for 10 minutes while getting worse. |
| LOW `!` | Drift, can't exit cleanly | Notification, a single tone. |
| TECHNICAL `?` | Leads off | Notification, a short tone. The monitor says it has lost its data instead of showing old numbers. |

Each alarm has a limit and a delay you can tune per token. "Silence" stops the
sound for two minutes. "Acknowledge" tells the monitor you have seen it.

## Live, replay and drill

Nothing in the app is made up, and anything that is not live says so.

- **LIVE** is the CoinGecko stream as it arrives.
- **REPLAY** is a stream recorded earlier by the Sentinel recorder, played back
  at its original speed through the same alarm engine. The bed, the alarm and
  the notification all say REPLAY and show when it was recorded. The two clips
  in `recordings/sample/` are real collapses captured on 10 December 2026; see
  [recordings/README.md](recordings/README.md).
- **DRILL** is a synthetic test alarm, to check that alarms reach your phone.
  It is labelled DRILL everywhere and left out of the burden report.

## Try it

The APK on the [releases page](https://github.com/0xNoramiya/telemetry/releases/latest)
is an emulator build. It talks to `http://10.0.2.2:8787`, which is how an
Android emulator reaches the computer it runs on, so it needs the server
running on that same computer:

1. Start the server (below) with your CoinGecko key.
2. Start an x86_64 Android emulator (it was tested on Android 15) and install
   the APK: `adb install telemetry-0.1.0-emulator.apk`.
3. Open Telemetry, choose "Observe a wallet without connecting", enter any
   Solana address, and admit a token. Or tap "Admit a token", find "Play a
   recording" and pick MAXING to watch the night above happen again.

A build for a real phone needs the server deployed at an `https://` address;
see [Build an APK](#build-an-apk).

## Run it from source

You need Node 22.13 or newer for the server, Node 24 for the app, and a
CoinGecko Pro API key on a plan with WebSocket access (Analyst or above).

### Server

```sh
cd server
cp .env.example .env      # then put your CoinGecko key in it
npm install
npm run dev               # http://localhost:8787
npm test                  # 104 tests, including real recorded streams
```

`GET /health` shows whether the CoinGecko stream is connected. The server works
without Firebase; alarms then reach the app only while it is running.

To deploy, follow the comments at the top of [fly.toml](fly.toml). Run one
machine only, because beds and alarm state live in the process.

### App

```sh
cd mobile
npm install
EXPO_PUBLIC_API_URL=http://<your-computer's-LAN-address>:8787 npx expo run:android
```

The default server address, `http://10.0.2.2:8787`, is the emulator's route to
your own machine. Observing a wallet, drills and replays work against a local
server as they are. Wallet sign-in against a local server also needs the
server's `PUBLIC_URL=https://telemetry.invalid`: Mobile Wallet Adapter only
accepts an https identity, so a development build presents that placeholder
and the server has to expect the same domain.

### Build an APK

```sh
EXPO_PUBLIC_API_URL=https://<your-server> eas build --platform android --profile dapp-store
```

That profile refuses to build without an `https://` server address. To build
the same APK on your own machine (JDK 17 and the Android SDK needed):

```sh
EXPO_PUBLIC_API_URL=https://<your-server> npx expo prebuild -p android --clean
(cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a)
# android/app/build/outputs/apk/release/app-release.apk
```

A local release build is signed with your own keystore when
`DAPP_KEYSTORE_PATH`, `DAPP_KEYSTORE_PWD` and `DAPP_KEY_PWD` are set, and with
the Android debug key when they are not (the build warns). A debug-signed APK
installs and runs, but must not go to the dApp Store.
[docs/dapp-store.md](docs/dapp-store.md) has the signing and publishing steps.

Push messaging is optional. Put a `google-services.json` in `mobile/` (it is
gitignored) or pass its path in `GOOGLE_SERVICES_JSON`, and give the server a
Firebase service account in `FIREBASE_SERVICE_ACCOUNT`. Without them the app
still builds and runs, and Firebase is left out of the APK entirely.

Alarms reach the phone two ways. While the app is running, a "Monitoring"
notification (an Android foreground service) holds its live connection, so
alarms arrive with the screen off and the phone locked. Push messaging is the
second way, and the only one that works after the app has been swiped out of
recent apps or stopped by Android. After installing, open Settings and work
down "Can this phone wake you?", then run a HIGH drill with the phone locked.

## Keys

- No API key is in the APK. The app's whole configuration is one server address.
- `.env` and `google-services.json` are gitignored, and `server/.env.example`
  lists what the server needs.
- The session the app stores is a bearer token for this server only, kept in
  Android's keystore-backed secure storage.
- Telemetry never sees a private key. Sign-in is a signed message (Sign In With
  Solana), and the exit swap is signed in your wallet through Mobile Wallet
  Adapter.

## Seeker

- Wallet connection uses Seeker Connect
  (`@solana-mobile/seeker-connect-react-native`), which speaks Mobile Wallet
  Adapter.
- A wallet holding a Seeker Genesis Token, or 1,000 SKR, gets the Seeker tier:
  40 beds instead of 5, insider watch on dev and top-holder wallets, and rapid
  response, where an unanswered HIGH alarm pages a paired second phone after
  60 seconds.
- SKR is admitted to a bed automatically for Seeker Genesis Token holders.

## What has and has not been checked

Checked by test or against the live services:

- The alarm engine, on synthetic cases and on real recorded streams (`server/test/`).
- The CoinGecko stream and every REST endpoint above, against the live API.
- The server end to end (observe a wallet, admit tokens, live socket, drill,
  silence, acknowledge) with `server/scripts/smoke.mts`.
- Jupiter quotes, against the live API.
- The app typechecks, lints, passes its unit tests, and builds to an APK.
- The APK in an Android emulator, against a local server on live CoinGecko
  data: observing a wallet, admitting tokens, the monitor and bedside screens,
  alarm limits, the burden report, a replay from start to its HIGH alarm, and
  drills at every priority. With the emulator locked by a PIN and asleep, the
  connection held and a HIGH alarm woke the screen and showed over the lock
  screen.
- Connect, sign-in and the exit swap, with real money on Solana mainnet. In the
  emulator, Seeker Connect handed off to Solana Mobile's Mobile Wallet Adapter
  test wallet. The wallet signed Sign In With Solana and the server accepted
  it. The Admit screen listed what the wallet really held. An exit of 25% of
  10.61 JUP was quoted by Jupiter, signed in the wallet and landed:
  [2.651902 JUP for 0.505018 USDC](https://solscan.io/tx/3yX15AbX4PYN2y6BkYuyZPfrALL5T7qQcc23WjK2oxjQZ9gF14nvboKiL79f3mCvYimdLrUNb1uNQYccEvVZEKvx)
  on 11 Dec 2026. That take, cut for length, is in the demo film.

Not checked yet, because it needs a real phone: sign-in and the exit in a
production wallet (the Seeker's own wallet, Phantom or Solflare) against a
deployed server, the alarm tones as heard through a speaker, behaviour under
Doze on battery and under Do Not Disturb, TalkBack, and push delivery with the
app closed.

## Repository

| Path | What it is |
| --- | --- |
| `mobile/` | The Android app. Expo and React Native, started from the official `npx solana-mobile@latest create` template. |
| `server/` | The only thing the app talks to. Holds every key, the CoinGecko stream, the alarm engine and the Jupiter exit. |
| `recordings/` | Real CoinGecko streams captured by the Sentinel recorder, and the clips offered for replay. |
| `docs/` | [Alarms](docs/alarms.md), [architecture](docs/architecture.md), [privacy policy](docs/privacy.md), [dApp Store release steps](docs/dapp-store.md), [submission answers](docs/submission.md). |
| `scripts/` | Alarm tone and icon generators, and the script that keeps the app's protocol types in step with the server's. |
| `site/` | The landing page at [telemetry-monitor-xi.vercel.app](https://telemetry-monitor-xi.vercel.app). Static HTML, CSS and JavaScript; deploy it with `vercel deploy` from that folder. |

## Credits

Claude Code wrote most of this code, working from a written build plan. The
photograph of a telemetry strip on the welcome screen and the concept for the
app icon were generated with Higgsfield (the originals are in
`mobile/assets/source/`). The icon set is redrawn from that concept by
`scripts/make_icons.py`, and the alarm tones are synthesised by
`scripts/make_tones.py`. The typeface is Barlow, under the SIL Open Font
License.

Telemetry is MIT licensed. The files that came with the Solana Mobile template
keep their Apache 2.0 licence, in `mobile/LICENSE`.
