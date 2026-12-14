/**
 * SqlExecutor implementations. All three run the same SQL text (one statement,
 * one `$1::jsonb` parameter, always returning rows): PGlite for tests, the
 * Supabase `pressbuy_sql` RPC for the Worker, and `pg` for self-hosting.
 * BIGINT / numeric strings are normalised to JS numbers.
 */
import type { FetchLike, JsonObject, JsonValue, SqlExecutor } from "../types/ports";

export class SqlError extends Error {
  readonly pgMessage: string;
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "SqlError";
    this.pgMessage = message;
    this.status = status;
  }
}

/** Minimal shape of a PGlite instance, structural so tests inject the real one. */
export interface PgliteLike {
  query<T>(query: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface PgPoolLike {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

function normaliseValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value.toString();
  }
  if (Array.isArray(value)) return value.map(normaliseValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normaliseValue(v);
    }
    return out;
  }
  return value;
}

function normaliseRows<R extends Record<string, unknown>>(rows: unknown[]): R[] {
  return rows.map((row) => normaliseValue(row) as R);
}

function toJsonObject(params: JsonObject): string {
  // Params are bound as a single JSON text value; Postgres casts it to jsonb.
  return JSON.stringify(params);
}

export function pgliteExecutor(db: PgliteLike): SqlExecutor {
  return {
    async query<R extends Record<string, unknown>>(sql: string, params: JsonObject): Promise<R[]> {
      let rows: unknown[];
      try {
        const result = await db.query(sql, [toJsonObject(params)]);
        rows = result.rows;
      } catch (err) {
        const message = err instanceof Error ? err.message : "pglite query failed";
        throw new SqlError(message);
      }
      return normaliseRows<R>(rows);
    },
  };
}

export interface SupabaseRpcOptions {
  readonly url: string;
  readonly serviceRoleKey: string;
  readonly fetch: FetchLike;
}

export function supabaseRpcExecutor(options: SupabaseRpcOptions): SqlExecutor {
  const base = options.url.replace(/\/+$/, "");
  const rpcUrl = `${base}/rest/v1/rpc/pressbuy_sql`;
  return {
    async query<R extends Record<string, unknown>>(sql: string, params: JsonObject): Promise<R[]> {
      // params is sent as the RPC body only; it is never logged.
      let response: Response;
      try {
        response = await options.fetch(rpcUrl, {
          method: "POST",
          headers: {
            apikey: options.serviceRoleKey,
            Authorization: `Bearer ${options.serviceRoleKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query: sql, params }),
        });
      } catch {
        throw new SqlError("supabase rpc transport failed");
      }
      if (!response.ok) {
        // PostgREST surfaces the Postgres message in the error body. Read it
        // without ever echoing the request params.
        let message = `supabase rpc failed with status ${response.status}`;
        try {
          const body: unknown = await response.json();
          if (body !== null && typeof body === "object") {
            const record = body as Record<string, unknown>;
            const candidates = [record["message"], record["error"], record["hint"]];
            for (const candidate of candidates) {
              if (typeof candidate === "string" && candidate.length > 0) {
                message = candidate;
                break;
              }
            }
          }
        } catch {
          // keep the generic message
        }
        throw new SqlError(message, response.status);
      }
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new SqlError("supabase rpc returned invalid json", response.status);
      }
      if (!Array.isArray(parsed)) {
        throw new SqlError("supabase rpc did not return a row array", response.status);
      }
      return normaliseRows<R>(parsed);
    },
  };
}

export function pgExecutor(pool: PgPoolLike): SqlExecutor {
  return {
    async query<R extends Record<string, unknown>>(sql: string, params: JsonObject): Promise<R[]> {
      let rows: unknown[];
      try {
        const result = await pool.query(sql, [toJsonObject(params)]);
        rows = result.rows;
      } catch (err) {
        const message = err instanceof Error ? err.message : "pg query failed";
        throw new SqlError(message);
      }
      return normaliseRows<R>(rows);
    },
  };
}

/** Coerce a value that may arrive as a BIGINT/numeric string to a JS number. */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) if (typeof item === "string") out.push(item);
    return out;
  }
  return [];
}

export function asJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(asJsonValue);
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = asJsonValue(v);
    }
    return out;
  }
  return String(value);
}
