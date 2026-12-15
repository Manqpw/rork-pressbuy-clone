import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { PostgresRunStore } from "../store/postgresRunStore";
import { pgliteExecutor, supabaseRpcExecutor } from "../store/executors";
import { ProviderRegistry } from "../providers/registry";
import { createJwtVerifier } from "../auth/jwksVerifier";
import { createWalletSignerFromEnv } from "../wallet/walletOrderSigner";
import { systemClock, type Clock, type EnvBag, type FetchLike } from "../types/ports";
import { Orchestrator } from "./orchestrator";

export interface Runtime {
  readonly store: PostgresRunStore;
  readonly registry: ProviderRegistry;
  readonly orchestrator: Orchestrator;
  readonly env: EnvBag;
  readonly localAuth: boolean;
  readonly signerConfigured: () => boolean;
  readonly signer: ReturnType<typeof createWalletSignerFromEnv>;
  verify(header: string | null): Promise<{ userId: string; email: string | null } | null>;
}

let runtimePromise: Promise<Runtime> | null = null;

function envBag(source: Record<string, string | undefined>): EnvBag {
  return source;
}

async function migrationSql(name: string): Promise<string> {
  const url = new URL(`../../migrations/${name}`, import.meta.url);
  return readFile(url.pathname, "utf8");
}

async function openStore(env: EnvBag): Promise<PostgresRunStore> {
  const supabaseUrl = env["SUPABASE_URL"] ?? env["EXPO_PUBLIC_SUPABASE_URL"];
  const serviceKey = env["SUPABASE_SERVICE_ROLE_KEY"];
  if (supabaseUrl && serviceKey) {
    return new PostgresRunStore(supabaseRpcExecutor({ url: supabaseUrl, serviceRoleKey: serviceKey, fetch: fetch }), systemClock);
  }
  const dataDir = env["PRESSBUY_DATA_DIR"] ?? `${process.cwd()}/.data/pressbuy`;
  const db = new PGlite(dataDir);
  await db.waitReady;
  const existing = await db.query<{ exists: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'checkout_runs') AS exists",
  );
  if (!existing.rows[0]?.exists) {
    await db.exec(await migrationSql("003_pressbuy_landed_cost_and_wallet.sql"));
    await db.exec(await migrationSql("004_pressbuy_bakeoff_consent_rls.sql"));
  }
  return new PostgresRunStore(pgliteExecutor(db), systemClock);
}

export function decodeLocalToken(header: string | null): { userId: string; email: string | null } | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token || !token.startsWith("local.")) return null;
  try {
    const json = Buffer.from(token.slice("local.".length), "base64url").toString("utf8");
    const parsed = JSON.parse(json) as { sub?: unknown; email?: unknown; exp?: unknown };
    if (typeof parsed.sub !== "string" || parsed.sub.length === 0) return null;
    if (typeof parsed.exp === "number" && parsed.exp * 1000 < Date.now()) return null;
    return { userId: parsed.sub, email: typeof parsed.email === "string" ? parsed.email : null };
  } catch {
    return null;
  }
}

export function issueLocalToken(email: string, name: string): { access_token: string; user: { id: string; email: string; name: string } } {
  const id = `local_${email.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "guest"}`;
  const payload = Buffer.from(JSON.stringify({ sub: id, email, name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 })).toString("base64url");
  return { access_token: `local.${payload}`, user: { id, email, name } };
}

export async function getRuntime(envSource: Record<string, string | undefined> = process.env as Record<string, string | undefined>): Promise<Runtime> {
  if (runtimePromise) return runtimePromise;
  runtimePromise = (async () => {
    const env = envBag(envSource);
    const store = await openStore(env);
    const clock: Clock = systemClock;
    const fetchFn: FetchLike = (input, init) => fetch(input, init);
    const registry = new ProviderRegistry(env, fetchFn, clock);
    const orchestrator = new Orchestrator(store, registry, clock, fetchFn);
    const signer = createWalletSignerFromEnv(env);
    const verifier = createJwtVerifier({ projectId: env["EXPO_PUBLIC_PROJECT_ID"] ?? "1wt54nvmaw3yekepo2753" });
    const localAuth = env["PRESSBUY_LOCAL_AUTH"] === "1";
    const runtime: Runtime = {
      store,
      registry,
      orchestrator,
      env,
      localAuth,
      signer,
      signerConfigured: () => signer.isConfigured,
      verify: async (header) => {
        if (localAuth) {
          const local = decodeLocalToken(header);
          if (local) return local;
        }
        const verified = await verifier.verify(header);
        return verified ? { userId: verified.userId, email: verified.email } : null;
      },
    };
    const timer = setInterval(() => {
      void orchestrator.tick().catch(() => undefined);
    }, 5000);
    timer.unref?.();
    return runtime;
  })();
  return runtimePromise;
}

export function resetRuntimeForTests(): void {
  runtimePromise = null;
}
