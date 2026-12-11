# Telemetry, the Android app

Started from the official Solana Mobile template (`npx solana-mobile@latest
create`, `expo-kit-minimal`). See the [repository README](../README.md) for
what the app does and how to run it.

```sh
npm install
EXPO_PUBLIC_API_URL=http://<server>:8787 npx expo run:android   # development build on a device or emulator
npm run build        # typecheck, then generate the android/ project
npm test             # unit tests
npm run lint:check
```

`lib/protocol.ts` is generated. Edit `server/src/protocol.ts` and run
`scripts/sync-protocol.sh` from the repository root.

The alarm tones in `assets/sounds/` come from `scripts/make_tones.py`, and the
icon set in `assets/images/` from `scripts/make_icons.py`.
