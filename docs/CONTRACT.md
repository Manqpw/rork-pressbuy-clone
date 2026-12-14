# PressBuy cross-component contract

Every workstream codes against this file. JSON shapes are in `backend/src/types/contracts.ts`
(TypeScript, authoritative) and mirrored in `ios/PressBuyCore/PressBuyModels.swift`. Do not rename
a field in one without the other. Money on the wire is an integer number of minor units.

## Addresses

- Orchestrator (dev / preview): `https://1wt54nvmaw3yekepo2753-backend.rork.live`
- Orchestrator (production): `https://pressbuy-clone.rork.app` (becomes `https://api.pressbuy.app` once the domain is connected)
- Pay site: the `web/` app (becomes `https://pay.pressbuy.app`)
- Clients pick dev vs production in ONE module: Swift `enum PressBuyBackend` with `#if DEBUG`; web `src/lib/backend.ts` by `.rork.live` host.

## Authentication

Every `/v1/*` route except the Apple Wallet web-service callbacks requires `Authorization: Bearer <JWT>`.
The orchestrator verifies the JWT itself (`backend/src/auth/jwksVerifier.ts`, RS256/ES256 via JWKS) and
accepts two issuers: Rork Auth (JWKS `https://api.rork.com/.well-known/jwks.json`, issuer
`https://api.rork.com/oauth/issuers/<projectId>` or `https://api.rork.com`, audience = project id) and,
when `STYTCH_PROJECT_ID` is set, Stytch. The user id is the verified `sub`. A missing or bad token is 401
`{ "error": "...", "code": "unauthorized" }`. A run owned by another user is 404 (never 403, never leaks existence).

Errors are always `{ "error": string, "code": string }`.

## Routes

| Method | Path | Body -> Response |
| --- | --- | --- |
| GET | `/ping` | -> `{ ok, now }` (no auth) |
| GET | `/v1/profile` | -> `ShoppingProfile` (created with defaults on first read) |
| PUT | `/v1/profile` | `ShoppingProfilePatch` -> `ShoppingProfile` |
| DELETE | `/v1/account` | -> `{ deleted: true }` (deletes every row of the user, then the Rork Auth user) |
| POST | `/v1/devices/live-activity-tokens` | `LiveActivityTokenRequest` -> `{ ok: true }` |
| POST | `/v1/captures` | `CaptureRequest` -> 202 `CaptureResponse`. 412 `consent_required` when an image is sent without AI consent. 422 `digital_goods_not_supported` for App Store 3.1.1. The body is never logged. |
| GET | `/v1/runs` | -> `OrderListResponse` (newest first) |
| GET | `/v1/runs/:runID/detail` | -> `OrderDetailResponse` |
| GET | `/v1/runs/:runID/events` | SSE. `event: detail` with `data: <OrderDetailResponse JSON>` on every change, `: keep-alive` comments every 15 s |
| PATCH | `/v1/runs/:runID/configuration` | `ConfigurationPatch` -> `OrderDetailResponse`. 409 `configuration_locked` once phase is `ordering` or later |
| POST | `/v1/runs/:runID/select-candidate` | `SelectCandidateRequest` -> `OrderDetailResponse` |
| POST | `/v1/runs/:runID/confirm` | -> `OrderDetailResponse` |
| POST | `/v1/runs/:runID/cancel` | -> `OrderDetailResponse` |
| POST | `/v1/runs/:runID/approve` | -> `OrderDetailResponse` (approves a price-drift or spending-limit escalation) |
| POST | `/v1/runs/:runID/reconcile` | -> `OrderDetailResponse` (after a 3DS / bank approval round trip) |
| POST | `/v1/runs/:runID/live-window` | `LiveWindowRequest` -> `OrderDetailResponse` |
| POST | `/v1/runs/:runID/simulate` | `SimulateRequest` -> `OrderDetailResponse`. 409 `not_dry_run` unless the run is a dry run |
| GET | `/v1/wallet/runs/:runID/archive` | -> `application/vnd.apple.order` bytes. Bearer JWT required. 503 `wallet_signing_not_configured` without the Order Type certificate |
| POST / DELETE | `/v1/wallet/v1/devices/:deviceId/registrations/:orderTypeId/:orderId` | Apple Wallet. `Authorization: AppleOrder <token>` |
| GET | `/v1/wallet/v1/devices/:deviceId/registrations/:orderTypeId?ordersModifiedSince=` | Apple Wallet |
| GET | `/v1/wallet/v1/orders/:orderTypeId/:orderId` | Apple Wallet. `Authorization: AppleOrder <token>` |
| POST | `/v1/wallet/v1/log` | Apple Wallet |
| GET | `/v1/bakeoff/summary?stage=<BakeoffStage>` | -> `BakeoffSummaryResponse` |
| POST | `/v1/bakeoff/replay` | `BakeoffReplayRequest` -> `BakeoffReplayResponse` |
| GET | `/v1/pay/status` | -> `PayStatusResponse` |
| POST | `/v1/pay/buyer-profiles` | `PayBuyerProfileRequest` -> `ShoppingProfile`. 503 `crossmint_not_configured` without the Crossmint key |
| POST | `/v1/pay/browser-profile` | -> `ShoppingProfile` (409-safe: reuses the existing Crossmint browser profile). 503 as above |
| POST | `/v1/pay/order-intents` | `PayOrderIntentRequest` -> `ShoppingProfile`. 503 as above |

CORS: every route answers `OPTIONS` and allows any origin with `Authorization, Content-Type` headers (bearer-token auth, no cookies).

## Phase machine

`scanning` -> (`needsAction`/`disambiguate`) -> `undoWindow` (landed <= autoBuyUndoMax) | `awaitingConfirm`
(<= instantConfirmMax) | `needsAction`/`spending_limit` -> `ordering` -> (`needsAction`/`three_ds` |
`needsAction`/`price_drift`) -> `purchased` -> `shipped` -> `delivered`. `cancelling` -> `cancelled` from any
pre-terminal phase; `failed` on unrecoverable errors. Unconfirmed `awaitingConfirm` holds expire to
`cancelled` after 90 s. Dry-run runs follow the same machine with a simulated checkout.

## Swift symbols shared between iOS workstreams

All of these live in `ios/PressBuyCore/` (compiled into app, Live Activity and Share extension) unless noted.
The module has `SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor`: core types are explicitly `nonisolated` + `Sendable`.

```swift
public nonisolated enum PressBuyBackend {            // PressBuyCore/PressBuyBackend.swift
    public static var baseURL: URL { get }           // #if DEBUG -> dev address, else production
    public static var payWebURL: URL { get }
}

public nonisolated enum OrchestratorError: Error, Sendable, LocalizedError {
    case notSignedIn, consentRequired, digitalGoodsNotSupported
    case server(status: Int, code: String, message: String)
    case transport(String), decoding(String)
}

public nonisolated final class OrchestratorClient: Sendable {   // no lazy var; backgroundSession is an eager `let`
    public static let shared: OrchestratorClient
    public func fetchProfile() async throws -> ShoppingProfile
    public func updateProfile(_ patch: ShoppingProfilePatch) async throws -> ShoppingProfile
    public func deleteAccount() async throws
    public func registerLiveActivityTokens(pushToStartToken: String?, runID: String?, activityPushToken: String?) async throws
    public func submitCapture(_ request: CaptureRequest) async throws -> CaptureResponse
    public func enqueueBackgroundCapture(_ request: CaptureRequest) throws      // spool file + background URLSession
    public func fetchOrders() async throws -> [OrderSummary]
    public func fetchOrderDetail(runID: String) async throws -> OrderDetailResponse
    public func orderEvents(runID: String) -> AsyncThrowingStream<OrderDetailResponse, any Error>   // SSE
    public func updateConfiguration(runID: String, patch: ConfigurationPatch) async throws -> OrderDetailResponse
    public func selectCandidate(runID: String, candidateID: String?) async throws -> OrderDetailResponse
    public func confirmOrder(runID: String) async throws -> OrderDetailResponse
    public func cancelOrder(runID: String) async throws -> OrderDetailResponse
    public func approveEscalation(runID: String) async throws -> OrderDetailResponse
    public func reconcile(runID: String) async throws -> OrderDetailResponse
    public func setLiveWindow(runID: String, enabled: Bool) async throws -> OrderDetailResponse
    public func simulate(runID: String, event: SimulatedEvent) async throws -> OrderDetailResponse
    public func downloadWalletArchive(runID: String) async throws -> Data
    public func fetchBakeoffSummary(stage: BakeoffStage) async throws -> BakeoffSummaryResponse
    public func replayBakeoff(limit: Int) async throws -> BakeoffReplayResponse
}

public nonisolated enum SessionTokenStore {          // shared-keychain session, used by every process
    /// Refreshes when expired. Pass the token the server just answered 401 to, to force a refresh.
    public static func validAccessToken(rejecting rejected: String? = nil) async -> String?
    public static var isSignedIn: Bool { get }
}

public nonisolated enum ConsentStore {               // App Group mirror of ShoppingProfile.aiConsentAtEpochSec
    public static var hasAIConsent: Bool { get }
    public static func setAIConsent(_ granted: Bool)
}

public nonisolated enum PendingDeepLinkStore {       // intents/extensions -> app root router
    public static func set(_ link: PressBuyDeepLink)
    public static func take() -> PressBuyDeepLink?
}

public nonisolated enum ThumbnailStore {
    public static func thumbnailURL(filename: String) -> URL?
    public static func loadThumbnail(filename: String) -> UIImage?   // preparingForDisplay()
    // processScreenshot(...) etc. as in the build spec
}

public nonisolated enum SealedURLValidator {
    public static func validate(_ string: String) -> URL?   // https + allowlist only
}
```

App target only (`ios/PressBuy/Services/`, `ios/PressBuy/Intents/`):

```swift
@Observable final class AuthManager { var user: User?; var isLoading: Bool; var isSigningIn: Bool
    var showError: Bool; var errorMessage: String
    func signIn(provider: String) async; func signOut() async; func accessToken(rejected: String?) async -> String? }
    // injected with .environment(authManager); tokens are stored through SessionTokenStore's shared keychain

@Observable final class CaptureCoordinator {         // static let shared
    var isCapturing: Bool
    /// Debounce lock, thumbnail + OCR, consent guard, upload, local Live Activity start.
    func capture(imageData: Data?, sourceURL: URL?, trigger: TriggerSource, shouldStripSystemChrome: Bool) async throws -> CaptureResponse
}

final class LiveActivityController {                 // static let shared
    func start(attributes: PurchaseActivityAttributes, state: PurchaseContentState) async
    func sync(detail: OrderDetailResponse) async     // update or end the local activity from fresh server state
    func end(runID: String) async
}

enum LiveActivityTokenSync { static func start() }   // called from PressBuyApp.init()

nonisolated enum WalletSaveOutcome: Sendable { case savedViaFinanceKit; case fallbackFileURL(URL) }
enum WalletOrderSaver { static func saveOrStageOrderArchive(runID: String, archiveData: Data) async throws -> WalletSaveOutcome }

final class BackgroundUploadAppDelegate: NSObject, UIApplicationDelegate   // wired with @UIApplicationDelegateAdaptor
```

Shared by app + Live Activity (`ios/PressBuyShared/`): `ConfirmOrderIntent`, `CancelOrderIntent`
(`LiveActivityIntent`, parameter `runID: String`).

App root (`ios/PressBuy/AppModel/AppRouter.swift`):

```swift
enum AppTab: Hashable { case orders, bakeoff, setup }
enum AppSheet: Identifiable, Hashable { case threeDS(runID: String), disambiguate(runID: String), legal }
@Observable final class AppRouter {          // static let shared; injected with .environment(AppRouter.shared)
    var selectedTab: AppTab                  // default .orders
    var ordersPath: [String]                 // runIDs pushed on the Orders NavigationStack (detail screens)
    var sheet: AppSheet?
    func handle(url: URL)                    // pressbuy:// links
    func open(_ link: PressBuyDeepLink)      // .detail -> push; .threeDS / .disambiguate -> push detail + sheet
    func consumePendingLink()                // PendingDeepLinkStore.take(); called when the scene becomes active
}
```

`PressBuyApp.swift` (services workstream) creates `AuthManager`, injects it and `AppRouter.shared` into the
environment, shows `ContentView()` (views workstream: sign-in gate, AI-consent screen, the three tabs), forwards
`.onOpenURL` to the router and calls `consumePendingLink()` on `scenePhase == .active`.

## Design system (all iOS surfaces)

"Customs docket": bone paper canvas, warm-white cards with 22 pt continuous corners and no shadows, hairline and
dashed perforation rules, one oversized landed total in tabular figures, solid black capsules for live orders,
vermilion only for the buy action / selected seller / bake-off leader. Colours: `PressBuyPalette` in
`ios/PressBuyCore/PressBuyPalette.swift`. Type: SF Pro; hero totals 56 pt bold `.monospacedDigit()`, titles 34 pt
bold, section labels 11 pt semibold uppercase tracked. Icons: SF Symbols, regular weight. The app is light-only
(`.preferredColorScheme(.light)`); the Live Activity is dark (island black).

Designs: https://rork.com/design/86jlcb0pov357 (Pick the item), https://rork.com/design/6k6qcl6kc8ksr (Order detail),
https://rork.com/design/07jg7te2uqanm (Orders), https://rork.com/design/hg5hwc39si69d (Bake-Off).

## Hard rules (apply to every file in the repo)

- No `Aside`, `com.aside.app`, `aside://`, `pay.aside.app` anywhere.
- No `TODO` / `FIXME`, no `any` in TypeScript, no `Task.detached`, no `@unchecked Sendable`, no `lazy var` on a Sendable class.
- Never call `menta.crossmint.com/mcp`, Firecrawl `/extract`, or Keepa for AU.
- `canonicalCheckoutUrl` is the only URL passed to UCP probes and Crossmint `request.startUrl`.
- No card number, CVC or OTP ever reaches logs, the database or a model prompt.
- Money maths in the backend is BigInt minor units with ppm rates and half-up rounding; never floating point.
- Offline stand-ins are deterministic and always labelled `live: false`; they never pretend to be the real provider.
