
/** Streaming 3:2 area resampling. Retain partial groups across relay packets. */
export class GeminiInput {
  private carry: number[] = [];
  convert(samples: Int16Array): string {
    const input = [...this.carry, ...samples];
    const groups = Math.floor(input.length / 3);
    const output = new Int16Array(groups * 2);
    for (let i = 0; i < groups; i++) {
      const a = input[i * 3]!,
        b = input[i * 3 + 1]!,
        c = input[i * 3 + 2]!;
      output[i * 2] = Math.round((2 * a + b) / 3);
      output[i * 2 + 1] = Math.round((b + 2 * c) / 3);
    }
    this.carry = input.slice(groups * 3);
    return base64(output);
  }
}

function base64(samples: Int16Array): string {
  let binary = '';
  for (const sample of samples) {
    binary += String.fromCharCode(sample & 255, (sample >> 8) & 255);
  }
  return btoa(binary);
}
