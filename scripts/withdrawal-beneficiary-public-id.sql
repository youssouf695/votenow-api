-- Référence publique des bénéficiaires. Les clés internes et les retraits ne changent pas.
CREATE OR REPLACE FUNCTION votenow_ulid(at timestamptz DEFAULT clock_timestamp()) RETURNS varchar LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
DECLARE
 alphabet constant text:='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
 stamp bigint:=floor(extract(epoch FROM at)*1000)::bigint;
 -- Seuls les six derniers octets d'un UUID v4 sont utilisés : ils sont entièrement aléatoires.
 random_bytes bytea:=substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6)||substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6)||substring(uuid_send(gen_random_uuid()) FROM 11 FOR 4);
 result text:='';
BEGIN
 FOR i IN 1..10 LOOP result:=substr(alphabet,(stamp&31)::integer+1,1)||result;stamp:=stamp>>5;END LOOP;
 FOR i IN 0..15 LOOP result:=result||substr(alphabet,(get_byte(random_bytes,i)&31)+1,1);END LOOP;
 RETURN result;
END $$;
ALTER TABLE withdrawal_beneficiaries ADD COLUMN IF NOT EXISTS public_id varchar(26);
UPDATE withdrawal_beneficiaries SET public_id=votenow_ulid(created_at) WHERE public_id IS NULL;
-- La valeur par défaut couvre aussi une version de l'API qui ne connaît pas encore la colonne.
ALTER TABLE withdrawal_beneficiaries ALTER COLUMN public_id SET DEFAULT votenow_ulid(), ALTER COLUMN public_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS withdrawal_beneficiaries_public_id_uidx ON withdrawal_beneficiaries(public_id);
