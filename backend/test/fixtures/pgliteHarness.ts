/**
 * Boots a real PGlite Postgres, applies migrations 003 then 004 verbatim,
 * and returns the same SqlExecutor the Worker uses in production.
 * Role grants for anon/authenticated/service_role are guarded inside 004 by
 * pg_roles existence checks, so no adaptation is needed for PGlite.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pgliteExecutor } from "../../src/store/executors";
import type { SqlExecutor } from "../../src/types/ports";

export interface PgliteHarness {
  readonly db: PGlite;
  readonly sql: SqlExecutor;
  close(): Promise<void>;
}

async function migrationSql(name: string): Promise<string> {
  return readFile(join(import.meta.dir, "../../migrations", name), "utf8");
}

export async function createPgliteHarness(): Promise<PgliteHarness> {
  const db = new PGlite();
  const m003 = await migrationSql("003_pressbuy_landed_cost_and_wallet.sql");
  const m004 = await migrationSql("004_pressbuy_bakeoff_consent_rls.sql");
  await db.exec(m003);
  await db.exec(m004);
  return {
    db,
    sql: pgliteExecutor(db),
    close: async (): Promise<void> => {
      await db.close();
    },
  };
}
