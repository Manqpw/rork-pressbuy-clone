BEGIN;

CREATE TABLE IF NOT EXISTS user_shopping_profiles (
 user_id TEXT PRIMARY KEY,
 country_code CHAR(2) NOT NULL DEFAULT 'AU',
 currency_code CHAR(3) NOT NULL DEFAULT 'AUD',
 postal_code TEXT NOT NULL DEFAULT '3207',
 auto_buy_undo_max_minor INTEGER NOT NULL DEFAULT 4000,
 instant_confirm_max_minor INTEGER NOT NULL DEFAULT 25000,
 undo_window_seconds INTEGER NOT NULL DEFAULT 6,
 include_club_pricing BOOLEAN NOT NULL DEFAULT FALSE,
 card_fx_spread_ppm INTEGER NOT NULL DEFAULT 20000,
 masked_payment_summary TEXT NOT NULL DEFAULT 'Visa ••4242',
 shipping_summary TEXT NOT NULL DEFAULT 'AusPost Locker · 3207',
 default_sizes_json JSONB NOT NULL DEFAULT '{"shoe":"US 10","top":"L","bottom":"32"}'::jsonb,
 buyer_profile_id TEXT,
 fallback_street_buyer_profile_id TEXT,
 browser_profile_id TEXT,
 active_order_intent_id TEXT,
 zero_fx_order_intent_id TEXT,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_live_activity_tokens (
 user_id TEXT PRIMARY KEY,
 push_to_start_token TEXT NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS checkout_runs (
 run_id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 trigger_source TEXT NOT NULL DEFAULT 'action_button',
 thumbnail_filename TEXT NOT NULL,
 phase TEXT NOT NULL,
 brand_name TEXT NOT NULL DEFAULT 'Retailer',
 gtin14 TEXT,
 base_mpn TEXT,
 tax_category TEXT NOT NULL DEFAULT 'standard',
 title TEXT NOT NULL,
 subtitle TEXT NOT NULL,
 price_display TEXT,
 size_display TEXT,
 payment_summary TEXT,
 shipping_summary TEXT,
 chain_generation INTEGER NOT NULL DEFAULT 1,
 live_pinning_enabled BOOLEAN NOT NULL DEFAULT TRUE,
 activity_started_at_ms BIGINT NOT NULL,
 chain_window_ends_at_epoch_sec BIGINT,
 activity_push_token TEXT,
 undo_deadline_epoch_sec BIGINT,
 locked_sku_json JSONB,
 landed_breakdown_json JSONB,
 candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
 screenshot_aspect_ratio DOUBLE PRECISION,
 checkout_channel TEXT NOT NULL DEFAULT 'crossmint',
 crossmint_run_id TEXT,
 crossmint_stream_url TEXT,
 escalation_kind TEXT,
 sealed_session_url_vault TEXT,
 order_confirmation_number TEXT,
 carrier_name TEXT,
 tracking_number TEXT,
 estimated_delivery TEXT,
 cancellation_policy_note TEXT NOT NULL DEFAULT 'Free instant void prior to merchant payment capture; post-capture cancellation depends on store dispatch cutoff.',
 wallet_auth_token TEXT NOT NULL,
 created_at_ms BIGINT NOT NULL,
 updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checkout_runs_user_created
 ON checkout_runs (user_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS run_variation_axes (
 run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
 axis_id TEXT NOT NULL,
 axis_label TEXT NOT NULL,
 options_json JSONB NOT NULL,
 selected_option TEXT,
 sort_order SMALLINT NOT NULL DEFAULT 0,
 PRIMARY KEY (run_id, axis_id)
);

CREATE TABLE IF NOT EXISTS run_vendor_offers (
 offer_id TEXT PRIMARY KEY,
 run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
 partition_bucket TEXT NOT NULL CHECK (partition_bucket IN ('domestic_authorized', 'domestic_3p', 'cross_border', 'quarantined')),
 seller_tier TEXT NOT NULL,
 origin_country CHAR(2) NOT NULL DEFAULT 'AU',
 vendor_name TEXT NOT NULL,
 canonical_checkout_url TEXT NOT NULL,
 affiliate_outbound_url TEXT,
 currency_code CHAR(3) NOT NULL DEFAULT 'AUD',
 price_source_used TEXT NOT NULL DEFAULT 'standard',
 item_fob_minor INTEGER NOT NULL,
 shipping_minor INTEGER NOT NULL DEFAULT 0,
 customs_duty_minor INTEGER NOT NULL DEFAULT 0,
 tax_gst_vat_minor INTEGER NOT NULL DEFAULT 0,
 gov_fees_minor INTEGER NOT NULL DEFAULT 0,
 carrier_fee_minor INTEGER NOT NULL DEFAULT 0,
 landed_total_minor INTEGER NOT NULL,
 unit_landed_minor INTEGER NOT NULL,
 item_price_display TEXT NOT NULL,
 shipping_display TEXT NOT NULL,
 tax_and_duty_display TEXT NOT NULL,
 landed_total_display TEXT NOT NULL,
 delta_badge TEXT NOT NULL,
 tax_regime_applied TEXT NOT NULL,
 warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
 quarantine_reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
 estimated_delivery TEXT NOT NULL,
 in_stock BOOLEAN NOT NULL DEFAULT TRUE,
 is_selected BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_run_vendor_offers_run
 ON run_vendor_offers (run_id, partition_bucket, landed_total_minor ASC);

CREATE TABLE IF NOT EXISTS gtin_vendor_offer_cache (
 cache_key TEXT PRIMARY KEY,
 dest_market CHAR(2) NOT NULL,
 zip_prefix TEXT NOT NULL DEFAULT '',
 gtin14 TEXT,
 base_mpn TEXT,
 normalized_query TEXT NOT NULL,
 offers_json JSONB NOT NULL,
 fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS run_timeline_events (
 event_id BIGSERIAL PRIMARY KEY,
 run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
 step_key TEXT NOT NULL,
 title TEXT NOT NULL,
 detail TEXT NOT NULL,
 state TEXT NOT NULL CHECK (state IN ('completed', 'current', 'upcoming', 'warning', 'cancelled')),
 occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS checkout_message_idempotency (
 crossmint_run_id TEXT NOT NULL,
 interaction_request_id TEXT NOT NULL,
 payment_message_id TEXT NOT NULL,
 submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY (crossmint_run_id, interaction_request_id)
);

CREATE TABLE IF NOT EXISTS wallet_device_registrations (
 device_library_identifier TEXT NOT NULL,
 order_type_identifier TEXT NOT NULL,
 order_identifier TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
 push_token TEXT NOT NULL,
 registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY (device_library_identifier, order_type_identifier, order_identifier)
);

COMMIT;
