# Recordings

The Sentinel recorder (`server/src/recorder/`) watches newly active Solana pools
on the CoinGecko onchain WebSocket and writes every frame it receives to
`sentinel-YYYY-MM-DD.jsonl`, one JSON object per line:

    {"rt": 1796925840631, "m": { ...the CoinGecko frame, untouched... }}
    {"rt": 1796925840631, "meta": {"event": "admit", "token": { ... }}}

`rt` is the time our server received the frame, in Unix milliseconds. Daily
files are gitignored: they are large and mostly quiet.

`sample/` holds the clips the app offers under "Play a recording". Each is one
token cut out of a daily file with `npm run scan -- <file> --extract <mint> <out>`,
and `sample/index.json` lists them. They are real streams. Nothing in them was
edited or generated.

| Clip | Recorded (UTC) | What happens |
| --- | --- | --- |
| `neuraworld-crash` | 10 Dec 2026, 18:04 | Price falls 61% in 48 seconds, then 54% of the pool's liquidity is pulled within five minutes. Price and liquidity only: see the note below. |
| `maxing-arrest` | 10 Dec 2026, 17:45 | Price halves in 40 seconds, then 56% of the pool's liquidity is pulled. |

The NEURAWORLD recording was made before the recorder chose pools for itself.
CoinGecko listed the token's emptied launch pool first, so the trades and order
flow captured with it are that pool's: about five dollars in all. The price and
liquidity in the recording are the real pool's. A replay therefore shows price
and liquidity and leaves the order flow blank, and no alarm that needs order
flow can fire in it.

A replay runs through the same alarm engine as live data, at the speed it was
recorded. In the app everything from a replay is labelled REPLAY and carries the
date it was recorded, on the bed, on the alarm, and in the notification.

On-chain data provided by GeckoTerminal. Powered by CoinGecko API: https://www.coingecko.com/en/api
