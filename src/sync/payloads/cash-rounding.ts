/** Centavos exactos, mitad arriba al peso; nunca usa coma flotante. */
export function cashRoundingAdjustment(total: number): number {
  if (!Number.isSafeInteger(total) || total < 0)
    throw new Error('Total fuera de rango.');
  const value = BigInt(total);
  const charged = ((value + 50n) / 100n) * 100n;
  if (charged > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('El total redondeado excede el límite permitido.');
  return Number(charged - value);
}
