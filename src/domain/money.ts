/** Money is always integer centavos. Never floats. */
export type Centavos = number;

export function assertCentavos(value: number, label = 'amount'): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer (centavos)`);
  }
}

/** Round half up for non-negative values using exact integer math: round(a * num / den). */
export function mulDivRound(a: Centavos, num: number, den: number): Centavos {
  assertCentavos(a, 'a');
  if (!Number.isSafeInteger(num) || num < 0) throw new RangeError('numerator must be a non-negative safe integer');
  if (!Number.isSafeInteger(den) || den <= 0) throw new RangeError('denominator must be a positive safe integer');
  const res = (BigInt(a) * BigInt(num) * 2n + BigInt(den)) / (BigInt(den) * 2n);
  if (res > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount out of safe range');
  return Number(res);
}
