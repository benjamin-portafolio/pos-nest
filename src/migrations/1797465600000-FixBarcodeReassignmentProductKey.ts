import { AllowInactiveBarcodeReassignment1797379200000 } from './1797379200000-AllowInactiveBarcodeReassignment';

/**
 * Reinstalls the corrected barcode guard on servers that already recorded the
 * previous migration. Inherits its transaction, recovery fence and fingerprint
 * refresh; does not rewrite business events, claims or issuance history.
 */
export class FixBarcodeReassignmentProductKey1797465600000 extends AllowInactiveBarcodeReassignment1797379200000 {}
