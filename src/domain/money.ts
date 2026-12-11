/** Money is always integer centavos. Never floats. */
export type Centavos = number;

export function assertCentavos(value: number, label = 'amount'): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer (centavos)`);
  }
}

/** Round half up for non-negative values using integer math: round(a * num / den). */
export function mulDivRound(a: Centavos, num: number, den: number): Centavos {
  if (den <= 0) throw new RangeError('denominator must be positive');
  return Math.floor((a * num * 2 + den) / (den * 2));
}
