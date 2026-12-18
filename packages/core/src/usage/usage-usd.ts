// Use the decimal value stored in the journal. Compare before rounding for display.
// The scale includes even the smallest positive finite JavaScript number (5e-324).
const scale = 324;

export function usdUnits(amount: number): bigint {
  const parts = String(amount).split('e');
  const mantissa = parts[0]!;
  const point = mantissa.indexOf('.');
  const fraction = point < 0 ? 0 : mantissa.length - point - 1;
  return (
    BigInt(mantissa.replace('.', '')) * 10n ** BigInt(scale + Number(parts[1] ?? 0) - fraction)
  );
}

export function usdValue(units: bigint): number {
  return Number(`${units}e-${scale}`);
}
