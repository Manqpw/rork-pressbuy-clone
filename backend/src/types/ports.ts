/**
 * Injectable ports shared by every backend module. Nothing in src/ reads the wall clock, opens a socket
 * or talks to Postgres except through these, so the Worker and the test suite run the same code.
 */

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Clock {
  nowMs(): number;
  sleepMs(ms: number): Promise<void>;
}

/**
 * One SQL statement, one transaction. Every statement uses exactly one bind parameter written
 * `$1::jsonb` and always returns rows (mutations end with RETURNING). See docs/BACKEND_ARCH.md.
 */
export interface SqlExecutor {
  query<R extends Record<string, unknown>>(sql: string, params: JsonObject): Promise<R[]>;
}

export type EnvBag = Readonly<Record<string, string | undefined>>;

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  sleepMs: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};
