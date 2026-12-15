// Use the decimal value stored in the journal. Compare before rounding for display.
// The scale includes even the smallest positive finite JavaScript number (5e-324).
const scale = 324;

export function usdUnits(amount: number): bigint {
  const [mantissa = '', exponent = '0'] = String(amount).split('e');
  const [whole = '', fraction = ''] = mantissa.split('.');
  return BigInt(whole + fraction) * 10n ** BigInt(scale + Number(exponent) - fraction.length);
}

export function usdValue(units: bigint): number {
  return Number(`${units}e-${scale}`);
}
