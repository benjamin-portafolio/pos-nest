import { hasBarcodeReassignmentSchema } from './barcode-reassignment-schema';
import { reservedBarcode, serverBarcodeIdentity } from './barcode-format';
interface BarcodeIssueRow {
  barcode: string;
  block_id: string | null;
  emitted: boolean;
  first_variant_id: string | null;
  generated_at_ms: string | null;
}
import { EntityManager } from 'typeorm';
import { ProductoCreadoPayload } from '../sync/payloads/producto-creado.payload';
/** Called inside product event transaction, after optimistic concurrency checks. */
export async function validateBarcodeAssignments(
  m: EntityManager,
  payload: ProductoCreadoPayload,
  installationId: string,
): Promise<string | null> {
  await m.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('barcode-space',0))",
  );
  const reassignmentInstalled = await hasBarcodeReassignmentSchema(m);
  const seen = new Map<string, string>();
  for (const v of payload.variants) {
    if (!v.barcode) continue;
    if (seen.has(v.barcode) && seen.get(v.barcode) !== v.id) {
      // Legacy duplicates are allowed only for their original variants.
      const rows = await m.query<{ variant_id: string }[]>(
        reassignmentInstalled
          ? 'SELECT c.variant_id FROM barcode_claims c JOIN product_variants v ON v.variant_id=c.variant_id JOIN products p ON p.product_id=v.product_id WHERE c.barcode=$1 AND c.variant_id=ANY($2::uuid[]) AND v.barcode=$1 AND v.active AND p.active'
          : 'SELECT variant_id FROM barcode_claims WHERE barcode=$1 AND variant_id=ANY($2::uuid[])',
        [v.barcode, [seen.get(v.barcode), v.id]],
      );
      if (rows.length !== 2) return 'Código repetido entre variantes.';
    }
    seen.set(v.barcode, v.id);
    const claims = await m.query<{ variant_id: string }[]>(
      'SELECT variant_id FROM barcode_claims WHERE barcode=$1',
      [v.barcode],
    );
    const ownClaim = claims.some((c) => c.variant_id === v.id);
    let canReassign = false;
    if (reassignmentInstalled && claims.length) {
      const owners = await m.query<
        { variant_id: string; available: boolean }[]
      >(
        'SELECT v.variant_id,(v.active AND p.active) AS available FROM product_variants v JOIN products p ON p.product_id=v.product_id WHERE v.barcode=$1',
        [v.barcode],
      );
      const existingAssignment = owners.some(
        (o) => o.variant_id === v.id && o.available,
      );
      const otherActive = owners.some(
        (o) => o.variant_id !== v.id && o.available,
      );
      canReassign = !otherActive && owners.some((o) => !o.available);
      if (otherActive && !existingAssignment)
        return 'El código ya pertenece a otra variante activa.';
    }
    if (claims.length && !ownClaim && !canReassign)
      return 'Código ocupado o retirado.';
    if (v.barcodeSource === 'generated') {
      let [issue] = await m.query<BarcodeIssueRow[]>(
        'SELECT * FROM barcode_issues WHERE barcode=$1',
        [v.barcode],
      );
      const identity = serverBarcodeIdentity(v.barcode);
      if (!issue && identity) {
        const value = identity.value.toString();
        const [block] = await m.query<{ block_id: string }[]>(
          "SELECT * FROM barcode_blocks WHERE installation_id=$1 AND kind='block' AND format_version=$3 AND $2::bigint BETWEEN range_start AND range_end",
          [installationId, value, identity.version],
        );
        if (block) {
          [issue] = await m.query<BarcodeIssueRow[]>(
            'INSERT INTO barcode_issues(barcode,block_id,emitted,generated_at_ms) VALUES($1,$2,true,$3) RETURNING *',
            [v.barcode, block.block_id, v.barcodeGeneratedAtMs ?? null],
          );
        }
      }
      if (
        !issue ||
        !issue.emitted ||
        (issue.first_variant_id &&
          issue.first_variant_id !== v.id &&
          !(reassignmentInstalled && (ownClaim || canReassign)))
      )
        return 'Emisión de código no acreditada para esta variante.';
      if (
        (issue.generated_at_ms == null
          ? null
          : Number(issue.generated_at_ms)) !== (v.barcodeGeneratedAtMs ?? null)
      ) {
        return 'Conserve la fecha original de emisión del código.';
      }
      if (!issue.first_variant_id) {
        const [owner] = await m.query<{ installation_id: string }[]>(
          'SELECT installation_id FROM barcode_blocks WHERE block_id=$1',
          [issue.block_id],
        );
        if (owner.installation_id !== installationId)
          return 'Código reservado por otra instalación.';
      }
    } else if (
      (
        await m.query<unknown[]>(
          'SELECT 1 FROM barcode_issues WHERE barcode=$1 AND emitted',
          [v.barcode],
        )
      ).length
    )
      return 'Conserve origen generado para un código emitido.';
    else if (reservedBarcode(v.barcode) && !ownClaim && !canReassign)
      return 'Espacio interno reservado: use un código emitido por el POS.';
  }
  return null;
}
