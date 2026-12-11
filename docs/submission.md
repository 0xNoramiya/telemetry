# Submission answers

Drafts for the Long Tail submission form (Seeker Mobile Apps track). Edit them
into your own voice before sending. Anything in angle brackets still needs a
real value.

## Project name

Telemetry

## One-line pitch

A bedside monitor for your wallet: it watches the liquidity, order flow and
price of every token you hold, and when one of them turns it wakes you with an
alarm modelled on a hospital monitor's, with the exit one tap away.

## What role does the CoinGecko API play?

It is the patient's pulse. Every number on the monitor and every alarm comes
from CoinGecko's onchain data, read on our server so no key is in the app.

- **WebSocket G1 `OnchainSimpleTokenPrice`**: price, pool reserve and total
  reserve for each admitted token. Drives the price and liquidity traces and
  the liquidity arrest, crash, haemorrhage and drift alarms.
- **WebSocket G5 `OnchainPoolStats`**: buys, sells, buyers, sellers and volume
  over 5 and 15 minutes. Drives the order flow trace, the sell pressure alarm
  and the selling condition of the crash alarm.
- **WebSocket G2 `OnchainTrade`**: individual trades, matched against the
  token's largest holders. Drives the insider dump alarm.
- **WebSocket G4 `OnchainNewToken`**: launchpad graduations, which is how the
  recorder finds young tokens to record.
- **REST `tokens/multi`**: prices a wallet's holdings and is the fallback check
  when a token's stream goes quiet.
- **REST `tokens/{address}/info`**: mint and freeze authority, honeypot flag,
  GT score and holder concentration. Drives the security change alarm.
- **REST `tokens/{address}/top_holders`**: the insider watch list.
- **REST `pools/{pool}/ohlcv/minute`**: backfills an hour of price history at
  admission, so the one hour alarms work from the first minute.
- **REST `tokens/{address}/pools` and `pools/multi`**: choose and read the pool
  to monitor when the first one listed is not the right one.
- **REST `trending_pools`**: candidates for the recorder.

The replays in the app are real CoinGecko streams, recorded on 10 Dec 2026 and
played back through the same alarm engine. They are labelled REPLAY with the
recording date wherever they appear.

## How does it use Solana?

- **Mobile Wallet Adapter through Seeker Connect**: connect and Sign In With
  Solana. The server verifies the signature and issues the session.
- **Wallet holdings** read from Solana RPC (SPL and Token-2022), so the monitor
  starts from what the wallet actually holds.
- **Exit swap** to USDC, routed by Jupiter and signed in the user's own wallet.
  Telemetry never holds keys or tokens.
- **Seeker Genesis Token and SKR** checked on chain to unlock the Seeker tier:
  more beds, insider watch, and rapid response to a second device.

## What was built during the hackathon

Everything in the repository was written inside the hackathon window (after
1 Dec 2026). The app started from the official Solana Mobile template
(`npx solana-mobile@latest create`).

## Links

- Repository: https://github.com/0xNoramiya/telemetry
- APK: https://github.com/0xNoramiya/telemetry/releases/tag/v0.1.0 (phone build, runs against the deployed server)
- Backend: https://telemetry-monitor.fly.dev
- Demo video (3 minutes or less): https://youtu.be/8vCdNj9aqK8
- Website: https://telemetry-monitor-xi.vercel.app

## Feedback for CoinGecko (optional field)

Three things we ran into, all with the onchain endpoints on Solana:

1. **The first pool in `tokens/multi?include=top_pools` is not always the pool
   to watch.** For a token just off a launchpad it was the emptied launch pool
   (reserve $3.79) while the G1 stream, in the same minute, named the funded
   pool in `pa` with a reserve of $26K. For SOL it was a pool of an unrelated
   token with a reported reserve of $1.8 billion. We now check the listed pool
   and fall back to `tokens/{address}/pools`. A documented ordering for
   `top_pools`, or a filter for reserve and for the token being the base side,
   would remove the need.
2. **G1 `tr` (total reserve) and `r` (pool reserve) can disagree for minutes.**
   In one 13 minute recording `r` ran from $31.4K down to $9.8K while `tr`, the
   total across all pools, stayed between $10.3K and $14.1K, so for part of it
   the total was below one pool's reserve. An alarm built on `tr` alone would
   have missed the pull. A note on how often each G1 field refreshes would
   help.
3. **WebSocket credits.** At 0.1 credit per message, one busy token on G2 can
   use thousands of credits a day, so we had to build a credit governor and
   switch trades on only for tokens someone asked to watch. A per-subscription
   message rate limit, or a throttled trade channel, would make G2 practical
   for a consumer app.
