# Architecture

## The shape

```
telemetry/
  server/     Node 22, TypeScript, Hono. Holds every key.
  mobile/     Expo, React Native. Holds one server address.
  recordings/ Captured CoinGecko streams.
```

The app is a display and an alarm bell. It makes no call to CoinGecko, Jupiter,
a Solana RPC node or Firebase admin; all four are reached through the server.
That is what keeps API keys out of the APK.

## Server

| Module | Job |
| --- | --- |
| `stream/cg-socket.ts` | One CoinGecko WebSocket. Callers say what they want subscribed; the socket reconciles that against the wire, reconnects with jittered backoff, restores every subscription, and recycles itself after 35 seconds of silence. |
| `stream/hub.ts` | Reference-counts subscriptions so two beds on one token share a stream, and routes each message to its owners. |
| `stream/governor.ts` | Counts credits per channel and per subscription against daily budgets. |
| `cg/rest.ts` | The CoinGecko REST calls, queued and spaced. |
| `cg/pool-choice.ts` | Decides whether the pool CoinGecko lists first for a token is one worth monitoring, and picks another when it is not. |
| `vitals/token-state.ts` | Everything known about one token: rolling series for price, reserves, flow and holder concentration, plus security flags and the insider list. |
| `vitals/conditions.ts` | Pure function: token state and limits in, a verdict per alarm out, with a plain-language sentence and its evidence. |
| `alarms/machine.ts` | Pure state machine per bed: delay, hysteresis, latching, silence, acknowledge, escalation, rapid response. |
| `alarms/log.ts` | Append-only alarm history and the burden report. |
| `alarms/push.ts` | FCM data messages. Optional. |
| `beds/monitor.ts` | One per token, shared by every bed on it. Builds the waveforms. |
| `beds/manager.ts` | Accounts, sessions, beds, and the loops: evaluate every second, pulse every 5 seconds, poll REST every 30 seconds. |
| `exit/jupiter.ts` | Quotes and executes the swap to USDC, and compares the quote with CoinGecko's price. |
| `auth/siws.ts`, `auth/tier.ts` | Sign-In With Solana, and the Seeker Genesis Token check. |
| `recorder/` | The Sentinel recorder, clip extraction, and replay. |
| `http/` | The REST API and the live WebSocket the app connects to. |

Conditions and the alarm machine are pure: no clock, no network, no storage.
That is why the same code runs live beds, replays a recording, and scans a
day's capture for events, and why its tests need no mocks.

State is kept in memory and written to JSON files in `data/` (accounts, beds
with their raised alarms, credit counters) and a JSONL alarm log. A restart
picks alarms up where they stood, so nothing sounds twice and an
acknowledgement is not forgotten. There is no database. One process owns
everything, so the server runs as a single instance.

### Which pool is monitored

Usually the pool CoinGecko lists first for the token. Two cases seen in live
data break that: a token just off a launchpad can list its emptied launch pool
ahead of the funded one, and a token that is the quote side of thousands of
pools (SOL) lists somebody else's pool. So when the listed pool holds under
$1,000 or does not trade the token as its base, the server reads the token's
pool list and takes the first funded pool that does. The price stream goes on
reporting the listed pool's reserve, which is ignored for such a token; its
liquidity is read over REST once a minute instead, and its price trace starts
from live data rather than from that pool's history.

### Data freshness

G1's total reserve refreshes only every few minutes, so liquidity arrest
watches both the monitored pool's reserve and the total, and takes the larger fall.
When a token's stream is quiet for 90 seconds the server checks it over REST,
and after 3 minutes without data it raises Leads off. A condition whose data
is stale holds its state instead of clearing: no data is not good news.

## App

| Path | Job |
| --- | --- |
| `lib/protocol.ts` | Generated copy of the server's contract. |
| `lib/api.ts`, `lib/live-store.ts` | REST client, and the store behind the live socket. The store lives outside React so a pulse re-renders only what changed. |
| `lib/session.tsx`, `lib/token.ts` | Session state, kept in secure storage. |
| `lib/wallet.ts` | Seeker Connect: sign-in, and signing the exit. |
| `lib/alarms.ts`, `lib/background.ts` | Notification channels, the full-screen alarm, lock-screen actions, and push handling. Notifications are the only source of sound, so an alarm sounds the same with the app open, backgrounded or closed. |
| `lib/theme.ts` | The look, in one place: a chart sheet with telemetry strips on it. Ink for traces and figures, colour only for alarm priority. |
| `components/trace.tsx` | One length of strip, drawn with Skia: the printed grid and the trace on it. New points sweep in over one pulse interval. |
| `components/ui.tsx` | Buttons, form lines, the REPLAY and DRILL stamps, the priority marks and the CoinGecko attribution. |
| `app/` | The screens: welcome, admit, central station, bedside, alarm limits, alarm, exit, burden, settings, Seeker tier, pairing. |
| `plugins/with-alarm-native.js` | Copies the alarm tones into Android resources, brings an app started cold by a HIGH alarm up over the lock screen, and gives the foreground service its type. |
| `modules/lock-screen/` | A few lines of Kotlin: lets the app show over the lock screen only while a HIGH alarm is unanswered. |
| `plugins/with-release-signing.js` | Signs the release APK with a keystore kept outside the repository, re-applied on every prebuild. |

### How an alarm reaches the phone

Android closes an app's network connections seconds after the screen goes
dark (seen on Android 15: "Destroyed live tcp sockets" as the phone slept).
So while there is at least one bed, the app keeps a "Monitoring" notification
up as a foreground service (type `specialUse`). With it the live socket
survives screen-off and lock, the alarm arrives over it, and a HIGH alarm's
full-screen notification wakes the screen. Push messaging covers what the
service cannot: an app swiped out of recent apps, stopped by Android, or
cut off in deep Doze on a phone that has not exempted it from battery
optimisation.

## The exit

1. The app asks the server for a quote. The server re-reads the wallet balance, asks Jupiter's Swap API for an order to USDC, and returns the unsigned transaction with CoinGecko's price beside the quote's implied price.
2. The app shows the gap between the two. A quote more than 5% under the market gets a warning before the sign button.
3. The wallet signs through Mobile Wallet Adapter. If it supports signing without sending, the server passes the signed transaction to Jupiter, which lands it. If it does not, the quote is requested without RFQ routes and the wallet signs and sends it itself.

Telemetry never holds a key or a token.

## Sign-in

The server issues a nonce; the wallet signs a Sign-In With Solana message
carrying it; the server checks the domain, the address, the nonce and the
ed25519 signature, burns the nonce, and returns a session. "Observe a wallet"
skips the signature and gives a read-only session that cannot exit.
