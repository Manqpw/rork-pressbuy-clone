# PressBuy backend module map

Runtime: one Cloudflare Worker (Hono) in `backend/`, entry `backend/index.ts`, Rork-managed Postgres (Supabase),
Durable Object alarms for timers. Tests: `bun test` with PGlite (real SQL). Everything that touches the outside
world (HTTP, clock, random, APNs, SQL) is injected, so the same code runs in the Worker and in tests.

## Shared injectables (`backend/src/types/ports.ts`, owned by the store workstream)

```ts
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
export type JsonObject = { [k: string]: JsonValue };
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface Clock { nowMs(): number; sleepMs(ms: number): Promise<void>; }
export interface SqlExecutor { query<R extends Record<string, unknown>>(sql: string, params: JsonObject): Promise<R[]>; }
```

### SQL convention (important)

The Worker has no direct Postgres socket to the managed database, so production SQL goes through ONE Postgres
function, `pressbuy_sql(query text, params jsonb) returns jsonb`, callable only by `service_role`
(`POST <SUPABASE_URL>/rest/v1/rpc/pressbuy_sql`, service-role key, server-side only). Therefore every statement in
`store/` obeys:

- exactly one bind parameter, written `$1::jsonb`; fields are read as `($1::jsonb->>'runId')`, cast as needed;
- every statement returns rows (mutations end with `RETURNING ...`);
- one statement = one transaction, so state transitions are single compare-and-set statements
  (`UPDATE ... WHERE run_id = ... AND phase = ANY(...) RETURNING *`), never read-then-write.

Executors: `pgliteExecutor(db)` (tests), `supabaseRpcExecutor({ url, serviceRoleKey, fetch })` (Worker),
`pgExecutor(pool)` (self-hosting with `DATABASE_URL`). All three run the same SQL text.

## Modules and owners

| Folder | Contents | Workstream |
| --- | --- | --- |
| `src/pricing/` | `gtinAndMpnNormalizer.ts`, `packAndBundleGuard.ts`, `landedCostEngine.ts`, `offerRanker.ts`, `money.ts` | pricing |
| `src/providers/` | `types.ts` (one interface per stage), `registry.ts` (env selection, failover, bake-off recording hook), one file per adapter, `offline/` stand-ins | providers |
| `src/resolver/scrapeUtils.ts` | SSRF guard, hidden-DOM / Unicode-tag sanitiser, JSON-LD + Shopify `.js` extraction | providers |
| `src/store/` | `postgresRunStore.ts`, executors, `ports.ts` lives in `src/types/` | store |
| `src/auth/jwksVerifier.ts` | Rork Auth + optional Stytch JWT verification | store |
| `migrations/004_*.sql` | bake-off, consent, dry-run, RLS, `pressbuy_sql` | store |
| `src/crossmint/crossmintCheckoutsClient.ts` | REST + SSE client | edge |
| `src/wallet/` | `.order` signer, Wallet web-service logic | edge |
| `src/apns/` | ES256 JWT cache, sender, payload clamp | edge |
| `src/chaining/activityRotationScheduler.ts` | 28,200,000 ms rotation | edge |
| `src/resolver/skuResolver.ts`, `src/checkout/`, `src/bakeoff/`, `src/routes/`, `src/durable/`, `index.ts` | orchestration, routes, timers, e2e | integration (runs after the others) |

## Environment variables (server-side unless noted)

`SUPABASE_URL` or `EXPO_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `EXPO_PUBLIC_PROJECT_ID`,
`EXPO_PUBLIC_TOOLKIT_URL`, `EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY` (Rork AI gateway), `RORK_AUTH_SECRET_KEY`,
`RORK_AUTH_URL`, `STYTCH_PROJECT_ID`, `CROSSMINT_API_KEY`, `CROSSMINT_API_BASE_URL`,
`APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_ENVIRONMENT`, `WALLET_ORDER_CERT_PEM`, `WALLET_ORDER_KEY_PEM`,
`WALLET_WWDR_CERT_PEM`, plus the provider selection and key variables listed in `.env.example`.
A missing key never throws at boot: that provider reports `live: false` and its offline stand-in answers.
