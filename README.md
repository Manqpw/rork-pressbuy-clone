# PressBuy

PressBuy captures an item from a product link or screenshot, compares sellers by landed cost, and follows a dry-run order through confirmation, shipping, and delivery.

Imported from [Manqpw/rork-pressbuy-clone](https://github.com/Manqpw/rork-pressbuy-clone) at `50402e2251150486d38716f402c8e4d7564d4fba`. This repository keeps its own git history. The original export's worker only answered `/ping`, and PressBuy Pay called the hosted Rork backend. A local run now uses the API in `backend/` together with the web app. Apple and Google sign-in still need `EXPO_PUBLIC_RORK_APP_KEY`; localhost can continue without it.

It contains three apps:

- **PressBuy** — iPhone app in [`ios/`](ios/), with a Live Activity and a Share Extension. Building it needs Xcode on macOS.
- **PressBuy API** — Cloudflare Worker and local server in [`backend/`](backend/).
- **PressBuy** web client and **PressBuy Pay** in [`web/`](web/).

Dry-run checkout is the default. It never contacts a merchant. Provider options stay wired when their keys are absent and answer as labelled offline stand-ins. Adding a key makes that option live.

## Run locally

Install [Bun](https://bun.sh).

Start the API:

```sh
cd backend
bun install
bun run dev
```

The API listens on `http://127.0.0.1:43188` and stores local data under `backend/.data`.

Start the web client:

```sh
cd web
bun install
bun run dev -- --host 127.0.0.1 --port 43187
```

Open `http://127.0.0.1:43187` and choose **Continue locally**. Orders, Bake-Off, Setup, and Pay all use the local API.

## Backend tests

```sh
cd backend
bun test
```

## Keys

Copy [`backend/.env.example`](backend/.env.example) and fill in only the keys you have. A missing key does not stop startup.

Vision uses `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and the Rork gateway variables. Visual search, catalog feeds, FX, tax, checkout, and deeplinks each have their own keys listed in that file. Crossmint checkout uses `CROSSMINT_API_KEY`. Card vaulting on Pay uses `VITE_CROSSMINT_CLIENT_API_KEY`.

Apple and Google sign-in use Rork Auth when `EXPO_PUBLIC_RORK_APP_KEY` is set. Local sign-in is available on localhost without that key.

## iOS

Open `ios/PressBuy.xcodeproj` in Xcode. Debug builds use the hosted Rork backend unless `PRESSBUY_LOCAL_API_URL` is set. `PRESSBUY_LOCAL_PAY_URL` overrides the pay site the same way.
