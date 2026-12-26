-- Contrôle des campagnes et des comptes. Additif : l'API précédente continue de fonctionner sans connaître ces objets.
CREATE TABLE IF NOT EXISTS campaign_controls (
 event_id uuid PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
 state text NOT NULL CHECK(state IN ('online','disabled','deleted')),
 actor_kind text NOT NULL CHECK(actor_kind IN ('admin','organizer')),
 previous_status text, previous_archived_at timestamptz,
 reason_code text, message text CHECK(char_length(message)<=1000),
 funds text NOT NULL DEFAULT 'free' CHECK(funds IN ('free','frozen','released','refunding')),
 claim_id varchar(26) REFERENCES financial_claims(id) ON DELETE RESTRICT,
 stop_requested_at timestamptz,
 updated_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS campaign_controls_claim ON campaign_controls(claim_id);
CREATE INDEX IF NOT EXISTS campaign_controls_state ON campaign_controls(state) WHERE state<>'online';

-- blocked : lecture et messagerie conservées. suspended : aucun accès (alerte de sécurité). deleted : compte clos, données conservées.
ALTER TABLE user_restrictions ADD COLUMN IF NOT EXISTS level text NOT NULL DEFAULT 'suspended' CHECK(level IN ('blocked','suspended','deleted'));
ALTER TABLE user_restrictions ADD COLUMN IF NOT EXISTS reason_code text;
ALTER TABLE user_restrictions ADD COLUMN IF NOT EXISTS message text CHECK(char_length(message)<=1000);
ALTER TABLE user_restrictions ADD COLUMN IF NOT EXISTS claim_id varchar(26) REFERENCES financial_claims(id) ON DELETE RESTRICT;

-- Aucun compte n'est effacé, même par une version antérieure de l'API.
CREATE OR REPLACE FUNCTION vn_guard_user_delete() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN RAISE EXCEPTION 'Un compte se ferme mais ne s''efface pas : ses données sont conservées.' USING ERRCODE='23514',CONSTRAINT='users_never_deleted'; END $$;
DROP TRIGGER IF EXISTS users_never_deleted ON users;
CREATE TRIGGER users_never_deleted BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION vn_guard_user_delete();

-- Une campagne désactivée ou supprimée ne redevient visible que par une décision enregistrée.
CREATE OR REPLACE FUNCTION vn_guard_controlled_campaign() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
 IF (NEW.status IS DISTINCT FROM OLD.status OR NEW.archived_at IS DISTINCT FROM OLD.archived_at)
   AND NEW.archived_at IS NULL AND NEW.status IN ('active','closed')
   AND EXISTS(SELECT 1 FROM campaign_controls c WHERE c.event_id=NEW.id AND c.state<>'online') THEN
  RAISE EXCEPTION 'Campagne désactivée par VoteNow' USING ERRCODE='23514',CONSTRAINT='campaign_control_guard';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS campaign_control_guard ON events;
CREATE TRIGGER campaign_control_guard BEFORE UPDATE OF status,archived_at ON events
 FOR EACH ROW EXECUTE FUNCTION vn_guard_controlled_campaign();

CREATE OR REPLACE FUNCTION vn_campaign_frozen(campaign uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT EXISTS(SELECT 1 FROM campaign_controls WHERE event_id=campaign AND funds IN ('frozen','refunding'))
$$;
-- Les gains antérieurs à l'isolation par campagne sont dans le solde global : cette part y est gelée aussi.
CREATE OR REPLACE FUNCTION vn_frozen_unallocated(owner uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT coalesce(sum(p.net_to_organizer),0)::bigint FROM campaign_controls c JOIN events e ON e.id=c.event_id
  JOIN payments p ON p.event_id=e.id AND p.status='success'
 WHERE e.organizer_id=owner AND c.funds IN ('frozen','refunding')
  AND NOT EXISTS(SELECT 1 FROM financial_book b WHERE b.kind='campaign_allocation' AND b.source_id=p.id)
$$;
-- Solde global réellement libre : négatif quand une demande déjà réservée entame l'argent gelé.
CREATE OR REPLACE FUNCTION vn_unfrozen_global(owner uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
 SELECT (u.balance_fcfa-coalesce((SELECT sum(-(line->>'amount')::numeric) FROM events e
   JOIN financial_book b ON true CROSS JOIN LATERAL jsonb_array_elements(b.lines) line
   WHERE e.organizer_id=u.id AND line->>'account'='organizer_campaign_available:'||e.id::text),0)-vn_frozen_unallocated(u.id))::bigint
 FROM users u WHERE u.id=owner
$$;
CREATE OR REPLACE FUNCTION vn_guard_frozen_funds() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE item jsonb:=to_jsonb(NEW); amount bigint;
BEGIN
 IF item->>'partner_id' IS NOT NULL OR coalesce((item->>'platform')::boolean,false) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NOT (OLD.status::text='pending' AND NEW.status::text IN ('processing','done')) THEN RETURN NEW; END IF;
 IF NEW.event_id IS NOT NULL THEN
  IF vn_campaign_frozen(NEW.event_id) THEN
   RAISE EXCEPTION 'Campaign funds frozen' USING ERRCODE='23514',CONSTRAINT='campaign_funds_frozen';
  END IF;
  RETURN NEW;
 END IF;
 IF vn_frozen_unallocated(NEW.organizer_id)=0 THEN RETURN NEW; END IF;
 -- À l'envoi, le montant est déjà sorti du solde : il suffit que l'argent gelé reste couvert.
 amount:=CASE WHEN TG_OP='UPDATE' THEN 0 ELSE coalesce(item->>'amount_fcfa',item->>'amount')::bigint END;
 IF vn_unfrozen_global(NEW.organizer_id)<amount THEN
  RAISE EXCEPTION 'Campaign funds frozen' USING ERRCODE='23514',CONSTRAINT='campaign_funds_frozen';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS withdrawals_frozen_funds ON withdrawals;
CREATE TRIGGER withdrawals_frozen_funds BEFORE INSERT OR UPDATE OF status ON withdrawals
 FOR EACH ROW EXECUTE FUNCTION vn_guard_frozen_funds();
DROP TRIGGER IF EXISTS card_transfers_frozen_funds ON wallet_internal_transfers;
CREATE TRIGGER card_transfers_frozen_funds BEFORE INSERT ON wallet_internal_transfers
 FOR EACH ROW EXECUTE FUNCTION vn_guard_frozen_funds();

REVOKE ALL ON campaign_controls FROM PUBLIC;
DO $$ DECLARE target text; BEGIN
 FOREACH target IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=target) THEN EXECUTE format('REVOKE ALL ON campaign_controls FROM %I',target); END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='votenow_app') THEN
  GRANT SELECT,INSERT,UPDATE ON campaign_controls TO votenow_app;
 END IF;
END $$;
