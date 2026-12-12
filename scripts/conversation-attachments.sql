-- Expand the existing PostgreSQL BYTEA attachment limit from 1 MiB to 5 MiB.
-- Additive to file rows and message links; no existing attachment is rewritten.
DO $$
DECLARE item record;
BEGIN
  IF to_regclass('public.financial_claim_files') IS NULL THEN
    RAISE EXCEPTION 'financial_claim_files is missing; apply the conversations migration first';
  END IF;

  FOR item IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.financial_claim_files'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%octet_length(content)%'
  LOOP
    EXECUTE format('ALTER TABLE public.financial_claim_files DROP CONSTRAINT %I', item.conname);
  END LOOP;

  ALTER TABLE public.financial_claim_files
    ADD CONSTRAINT financial_claim_files_content_size_check
    CHECK (octet_length(content) BETWEEN 1 AND 5242880);
END $$;
