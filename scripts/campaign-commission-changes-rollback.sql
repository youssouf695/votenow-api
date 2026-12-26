-- Refusé dès qu'un avenant existe : l'historique d'argent ne s'efface pas.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM campaign_commission_changes) THEN RAISE EXCEPTION 'Des avenants de commission sont enregistrés : retour arrière refusé'; END IF;
END $$;
CREATE OR REPLACE FUNCTION vn_contract_before_publish() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE mandatory boolean; applicable organizer_contracts%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
  NEW.contract_publication_recorded := OLD.contract_publication_recorded;
 ELSE
  NEW.contract_publication_recorded := false;
 END IF;
 IF NEW.contract_publication_recorded OR NEW.archived_at IS NOT NULL OR NEW.status NOT IN ('active','closed') THEN
  RETURN NEW;
 END IF;
 SELECT required INTO mandatory FROM organizer_contract_settings WHERE singleton FOR SHARE;
 IF mandatory THEN
  SELECT * INTO applicable FROM organizer_contracts WHERE event_id=NEW.id AND sent_at IS NOT NULL
  ORDER BY version DESC LIMIT 1;
  IF applicable.status IS DISTINCT FROM 'accepted' OR applicable.organizer_id IS DISTINCT FROM NEW.organizer_id
     OR applicable.commission_rate IS DISTINCT FROM NEW.commission_rate OR applicable.signed_at IS NULL THEN
   RAISE EXCEPTION 'CONTRACT_REQUIRED' USING ERRCODE='23514',CONSTRAINT='organizer_contract_before_publish';
  END IF;
 END IF;
 NEW.contract_publication_recorded := true;
 RETURN NEW;
END $$;
DROP TABLE IF EXISTS campaign_commission_changes;
DROP FUNCTION IF EXISTS vn_guard_commission_change();
