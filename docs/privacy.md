# Privacy policy

Last updated 11 December 2026.

Telemetry is a monitoring app for Solana tokens. This page says what it
collects and what it does with it.

## What the app sends to the Telemetry server

- **Your wallet's public address**, when you connect a wallet or enter an address to observe. It is used to read that wallet's token balances and to decide which tokens you can monitor.
- **A signed sign-in message**, when you connect a wallet. It proves you control the address. It authorises nothing else and moves nothing.
- **Which tokens you chose to monitor, and your alarm limits.**
- **What you did with each alarm**: when it was raised, silenced, acknowledged, and whether you exited the position afterwards. This is what the alarm burden report is built from.
- **A push messaging address for your device**, if the build includes push messaging and you allow notifications. It is used only to deliver alarms.
- **Signed swap transactions**, when you choose to exit a position and your wallet returns a signed transaction for the server to submit.

## What the app does not collect

No name, email address, phone number, contacts, location, advertising
identifier or analytics. There are no third-party analytics or advertising
libraries in the app. Telemetry never has access to your private keys or seed
phrase; signing happens in your wallet app.

## Where it is stored

On the Telemetry server, for as long as you use the app. Wallet addresses are
public information on Solana; the rest (your monitored tokens, limits, alarm
history) is kept to run the service for you and is not sold or shared.

On your phone, the app keeps a session token in Android's secure storage.
Disconnecting the wallet in Settings deletes it.

## Who else receives data

To do its job the server sends requests to:

- **CoinGecko**, for token prices, liquidity, trades and holder data. Requests name tokens and pools, not you.
- **A Solana RPC provider**, to read your wallet's public token balances.
- **Jupiter**, when you ask for an exit quote or submit a swap. The request includes your wallet's public address, as any swap must.
- **Firebase Cloud Messaging (Google)**, to deliver alarm notifications, if push messaging is enabled.

## Deleting your data

Disconnect the wallet in Settings to end your session. To have the server's
record of your wallet (monitored tokens, limits, alarm history) deleted,
contact the developer through the repository's issue tracker.

## Not advice

Telemetry reports what on-chain data shows and raises alarms on rules you can
tune. It is not financial advice, and an alarm is not a prediction.
