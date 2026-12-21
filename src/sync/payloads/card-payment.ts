/** Snapshot exacto: centavos enteros, puntos base y redondeo mitad arriba. */
export class CardPayment {
  private constructor(
    readonly commissionBps: number,
    readonly chargeCustomer: boolean,
    readonly chargedMinor: number,
    readonly feeMinor: number,
    readonly netMinor: number,
  ) {}
  static calculate(sale: number, bps: number, charge: boolean) {
    if (
      !Number.isSafeInteger(sale) ||
      sale < 0 ||
      !Number.isInteger(bps) ||
      bps < 0 ||
      bps >= 10000 ||
      typeof charge !== 'boolean'
    )
      throw new Error('Importe o comisión de tarjeta inválidos.');
    const round = (n: bigint, d: bigint) => {
      const result = (2n * n + d) / (2n * d);
      if (result > BigInt(Number.MAX_SAFE_INTEGER))
        throw new Error('Cobro de tarjeta fuera de rango.');
      return Number(result);
    };
    const gross = charge
      ? round(BigInt(sale) * 10000n, 10000n - BigInt(bps))
      : sale;
    const fee = round(BigInt(gross) * BigInt(bps), 10000n);
    return new CardPayment(bps, charge, gross, fee, gross - fee);
  }
  static fromJson(value: unknown, sale: number): CardPayment {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Desglose de tarjeta inválido.');
    const j = value as Record<string, unknown>;
    const expected = this.calculate(
      sale,
      j.commission_bps as number,
      j.charge_customer as boolean,
    );
    for (const [key, v] of Object.entries(expected.toJson()))
      if (j[key] !== v) throw new Error('Desglose de tarjeta inconsistente.');
    return expected;
  }
  toJson() {
    return {
      commission_bps: this.commissionBps,
      charge_customer: this.chargeCustomer,
      charged_minor: this.chargedMinor,
      fee_minor: this.feeMinor,
      net_minor: this.netMinor,
    };
  }
}
