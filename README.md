# PressBuy Clone

PressBuy is a screen-to-checkout shopping project imported from [Manqpw/rork-pressbuy-clone](https://github.com/Manqpw/rork-pressbuy-clone) at commit `50402e2251150486d38716f402c8e4d7564d4fba`.

It contains three apps:

- **PressBuy** — iPhone app in [`ios/`](ios/), with a Live Activity and a Share Extension. Building it needs Xcode on macOS.
- **PressBuy API** — Cloudflare Worker in [`backend/`](backend/). The checked-in worker entry currently answers `/ping` and returns `not_found` for every other path. Pricing, wallet, and provider modules live beside that entry and are covered by the backend tests.
- **PressBuy Pay** — web app in [`web/`](web/) for card vaulting, delivery profiles, and spending caps.

## Run PressBuy Pay locally

Install [Bun](https://bun.sh), then:

```sh
cd web
bun install
bun run dev -- --host 127.0.0.1 --port 43187
```

Open `http://127.0.0.1:43187`.

On localhost, PressBuy Pay calls the hosted Rork backend at `https://1wt54nvmaw3yekepo2753-backend.rork.live`. Sign-in uses Rork Auth and needs `EXPO_PUBLIC_RORK_APP_KEY`. The Rork export leaves that key empty, so sign-in does not complete until the key is supplied. Card vaulting also needs `VITE_CROSSMINT_CLIENT_API_KEY`.

## Run backend tests

```sh
cd backend
bun install
bun test
```

The imported suite currently reports 62 passing tests and 2 failures in `backend/test/pricing.spec.ts`:

- `zero-FX card (spread 0) is the identity on foreign currency`
- `async engine honours injected FX and tax providers`

## iOS

Open `ios/PressBuy.xcodeproj` in Xcode. Debug builds point at the hosted Rork backend and pay site. `ios/PressBuy/Config.swift` leaves `EXPO_PUBLIC_RORK_APP_KEY` empty, and toolkit calls need a Rork secret that is not part of this export.
