import { EntityManager } from 'typeorm';

export const BARCODE_REASSIGNMENT_CAPABILITY = 'barcode_reassignment_v1';

export async function hasBarcodeReassignmentSchema(m: EntityManager) {
  const [row] = await m.query<{ installed: boolean }[]>(
    "SELECT coalesce(position('can_reassign' in pg_get_functiondef(to_regprocedure('protect_variant_barcode()'))) > 0,false) AS installed",
  );
  return row?.installed === true;
}

export const BARCODE_REASSIGNMENT_FUNCTION = `CREATE OR REPLACE FUNCTION protect_variant_barcode() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE can_reassign boolean;
BEGIN
  IF NEW.barcode IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('barcode-space',0));
  SELECT EXISTS(SELECT 1 FROM product_variants v JOIN products p ON p.product_id=v.product_id
      WHERE v.barcode=NEW.barcode AND (NOT v.active OR NOT p.active))
    AND NOT EXISTS(SELECT 1 FROM product_variants v JOIN products p ON p.product_id=v.product_id
      WHERE v.barcode=NEW.barcode AND v.variant_id<>NEW.variant_id AND v.active AND p.active)
    INTO can_reassign;

  IF TG_OP='UPDATE' AND NEW.active AND (NOT OLD.active OR OLD.barcode IS DISTINCT FROM NEW.barcode)
    AND EXISTS(SELECT 1 FROM product_variants v JOIN products p ON p.product_id=v.product_id
      WHERE v.barcode=NEW.barcode AND v.variant_id<>NEW.variant_id AND v.active AND p.active) THEN
    RAISE EXCEPTION 'El código ya pertenece a otra variante activa' USING ERRCODE='23505';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode AND variant_id=NEW.variant_id)
    AND EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode) AND NOT can_reassign THEN
    RAISE EXCEPTION 'Código ocupado o retirado' USING ERRCODE='23505';
  END IF;
  IF NEW.barcode_source='generated' THEN
    IF NOT EXISTS(SELECT 1 FROM barcode_issues WHERE barcode=NEW.barcode AND emitted
      AND (first_variant_id IS NULL OR first_variant_id=NEW.variant_id OR can_reassign
        OR EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode AND variant_id=NEW.variant_id))) THEN
      RAISE EXCEPTION 'Código generado sin emisión acreditada' USING ERRCODE='23514';
    END IF;
    UPDATE barcode_issues SET first_variant_id=NEW.variant_id WHERE barcode=NEW.barcode AND first_variant_id IS NULL;
  ELSIF EXISTS(SELECT 1 FROM barcode_issues WHERE barcode=NEW.barcode AND emitted) THEN
    RAISE EXCEPTION 'Conserve origen generado' USING ERRCODE='23514';
  ELSIF NEW.barcode ~ '^(290[01][0-9]{28}|2900[0-9]{8}|29[0-9]{16})$'
    AND NOT EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode AND variant_id=NEW.variant_id)
    AND NOT can_reassign THEN
    RAISE EXCEPTION 'Espacio interno reservado' USING ERRCODE='23514';
  END IF;
  INSERT INTO barcode_claims VALUES(NEW.barcode,NEW.variant_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$`;
