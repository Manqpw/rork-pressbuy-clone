-- PressBuy migration 004: bake-off persistence, AI consent / dry-run flags, capture
-- signals for replay, row level security lockdown, and the single pressbuy_sql
-- RPC the Worker uses to reach Postgres (service_role only).
-- Idempotent: every statement is safe to replay.

BEGIN;

-- ---------------------------------------------------------------------------
-- Consent and dry-run flags on the shopping profile
-- ---------------------------------------------------------------------------

ALTER TABLE user_shopping_profiles
  ADD COLUMN IF NOT EXISTS ai_consent_at_epoch_sec BIGINT,
  ADD COLUMN IF NOT EXISTS dry_run_checkout BOOLEAN NOT NULL DEFAULT TRUE;

-- ---------------------------------------------------------------------------
-- Checkout run extras: dry run, product image, totals, selected offer,
-- awaiting-confirm deadline, sanitised capture signals, wallet freshness.
-- capture_json holds OCR text, GTINs, source URL and market only: never image
-- bytes and never payment data.
-- ---------------------------------------------------------------------------

ALTER TABLE checkout_runs
  ADD COLUMN IF NOT EXISTS dry_run BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS product_image_url TEXT,
  ADD COLUMN IF NOT EXISTS crossmint_total_minor INTEGER,
  ADD COLUMN IF NOT EXISTS currency_code CHAR(3),
  ADD COLUMN IF NOT EXISTS landed_total_minor INTEGER,
  ADD COLUMN IF NOT EXISTS selected_offer_id TEXT,
  ADD COLUMN IF NOT EXISTS awaiting_confirm_deadline_epoch_sec BIGINT,
  ADD COLUMN IF NOT EXISTS capture_json JSONB,
  ADD COLUMN IF NOT EXISTS wallet_updated_at_epoch_sec BIGINT;

CREATE INDEX IF NOT EXISTS idx_checkout_runs_phase_chain
  ON checkout_runs (phase, chain_window_ends_at_epoch_sec);
CREATE INDEX IF NOT EXISTS idx_checkout_runs_awaiting_deadline
  ON checkout_runs (awaiting_confirm_deadline_epoch_sec)
  WHERE phase = 'awaitingConfirm';
CREATE INDEX IF NOT EXISTS idx_checkout_runs_undo_deadline
  ON checkout_runs (undo_deadline_epoch_sec)
  WHERE phase = 'undoWindow';

-- ---------------------------------------------------------------------------
-- Vendor offer extras: which provider found it, merchant domain, landed-cost
-- breakdown lines, and the raw provider payload for bake-off analysis.
-- ---------------------------------------------------------------------------

ALTER TABLE run_vendor_offers
  ADD COLUMN IF NOT EXISTS provider_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS vendor_domain TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS breakdown_lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS raw_offer_json JSONB;

-- ---------------------------------------------------------------------------
-- Bake-off provider runs: one row per provider invocation, scored later.
-- offers_json keeps the offers that invocation produced (no payment data).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS bakeoff_provider_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
  user_id TEXT,
  stage TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  live BOOLEAN NOT NULL DEFAULT FALSE,
  ok BOOLEAN NOT NULL DEFAULT FALSE,
  error_code TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL DEFAULT 0,
  resolved_identity TEXT,
  best_landed_total_minor INTEGER,
  offer_count INTEGER NOT NULL DEFAULT 0,
  offers_json JSONB,
  created_at_epoch_sec BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bakeoff_stage_provider
  ON bakeoff_provider_runs (stage, provider_id, created_at_epoch_sec);
CREATE INDEX IF NOT EXISTS idx_bakeoff_run_stage
  ON bakeoff_provider_runs (run_id, stage);

-- ---------------------------------------------------------------------------
-- Payment idempotency: one row claimed before a payment message is submitted
-- to Crossmint, keyed on the interaction so a retried submit is a no-op.
-- Ids only: never card data, never a payment-method secret.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS payment_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  user_id TEXT,
  run_id TEXT,
  crossmint_run_id TEXT NOT NULL,
  interaction_request_id TEXT NOT NULL,
  payment_message_id TEXT,
  order_intent_ref TEXT,
  created_at_epoch_sec BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_payment_idempotency_run
  ON payment_idempotency_keys (run_id, created_at_epoch_sec);
CREATE INDEX IF NOT EXISTS idx_payment_idempotency_crossmint
  ON payment_idempotency_keys (crossmint_run_id, interaction_request_id);

-- ---------------------------------------------------------------------------
-- Row level security: enabled on every table with NO policies, so the anon
-- and authenticated roles can read and write nothing. Only service_role
-- (which bypasses RLS) reaches the data, through pressbuy_sql.
-- ---------------------------------------------------------------------------

ALTER TABLE user_shopping_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_live_activity_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_variation_axes ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_vendor_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE gtin_vendor_offer_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_timeline_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_message_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_device_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bakeoff_provider_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_idempotency_keys ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- pressbuy_sql(query text, params jsonb): runs one statement with $1 bound to
-- params and aggregates its rows into a JSON array. SECURITY DEFINER so the
-- service_role caller runs it as the owner; EXECUTE is revoked from everyone
-- except service_role below.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pressbuy_sql(query text, params jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  result jsonb := '[]'::jsonb;
BEGIN
  FOR r IN EXECUTE query USING params LOOP
    result := result || to_jsonb(r);
  END LOOP;
  RETURN result;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.pressbuy_sql(text, jsonb) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.pressbuy_sql(text, jsonb) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.pressbuy_sql(text, jsonb) TO service_role';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.pressbuy_sql(text, jsonb) FROM PUBLIC;

COMMIT;
