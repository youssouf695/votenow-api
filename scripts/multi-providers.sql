ALTER TABLE provider_capabilities ADD COLUMN IF NOT EXISTS exact_net_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE provider_tariff_versions ADD COLUMN IF NOT EXISTS customer_fee_bps integer
  CHECK(customer_fee_bps BETWEEN 0 AND 10000);

CREATE TABLE IF NOT EXISTS provider_runtime_health(
 capability_id uuid PRIMARY KEY REFERENCES provider_capabilities(id),
 failures integer NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 100),
 suspended_until timestamptz,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS provider_balance_observations(
 account_id uuid PRIMARY KEY REFERENCES provider_accounts(id),
 total numeric(18,4) NOT NULL CHECK(total>=0),
 mtn numeric(18,4) CHECK(mtn>=0),
 orange numeric(18,4) CHECK(orange>=0),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON provider_runtime_health,provider_balance_observations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON provider_runtime_health,provider_balance_observations TO votenow_app;

INSERT INTO payment_providers(id,code,enabled)
 VALUES('730c6100-862a-4a8f-9537-205bd7c03f01','campay',false) ON CONFLICT(code) DO NOTHING;
INSERT INTO provider_accounts(id,provider_code,environment,account_key,enabled)
 VALUES('730c6100-862a-4a8f-9537-205bd7c03f02','campay','sandbox','default',false),
       ('730c6100-862a-4a8f-9537-205bd7c03f03','campay','production','default',false)
 ON CONFLICT(provider_code,environment,account_key) DO NOTHING;
-- Disabled placeholders carry no inferred production tariff or confirmed limit.
INSERT INTO provider_capabilities(id,account_id,direction,rail,country,currency,enabled,priority,min_amount,max_amount)
 SELECT gen_random_uuid(),a.id,d.direction,r.rail,'CMR','XAF',false,1,1,1
 FROM provider_accounts a CROSS JOIN (VALUES('deposit'),('payout')) d(direction)
 CROSS JOIN (VALUES('mtn_momo'),('orange_money')) r(rail)
 WHERE a.provider_code='campay' AND a.account_key='default'
 ON CONFLICT(account_id,direction,rail,country,currency) DO NOTHING;
UPDATE provider_capabilities c SET priority=2 FROM provider_accounts a
 WHERE a.id=c.account_id AND a.provider_code='kpay' AND c.priority<>2;

-- Lock the envelope without granting the writer permission to fabricate funding.
CREATE OR REPLACE FUNCTION vn_lock_payout_funding(target uuid) RETURNS bigint
 LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
 SELECT funded_fcfa FROM public.payout_fee_funding WHERE account_id=target FOR UPDATE
 $$;
REVOKE ALL ON FUNCTION vn_lock_payout_funding(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION vn_lock_payout_funding(uuid) TO votenow_app;

CREATE TABLE IF NOT EXISTS provider_callback_hints(
 operation_id uuid NOT NULL REFERENCES kpay_operations(id),
 provider_reference uuid NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(operation_id,provider_reference)
);
REVOKE ALL ON provider_callback_hints FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON provider_callback_hints TO votenow_app;
