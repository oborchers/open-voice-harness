import type { GptAudioFormat } from './generated/provider-contracts';
import { base64, wireAudio } from './protocol';

const relayRate = 24000;

/** Repacketize samples by their time-weighted area, carrying partial samples across packets. */
class AudioRate {
  private remaining: number;
  private sum = 0;
  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {
    this.remaining = from;
  }
  convert(samples: Int16Array): Int16Array {
    if (this.from === this.to) return samples;
    const output = new Int16Array(
      Math.floor((samples.length * this.to + this.from - this.remaining) / this.from),
    );
    let position = 0;
    for (const sample of samples) {
      let duration = this.to;
      while (duration > 0) {
        const weight = Math.min(duration, this.remaining);
        this.sum += sample * weight;
        this.remaining -= weight;
        duration -= weight;
        if (this.remaining === 0) {
          output[position++] = Math.round(this.sum / this.from);
          this.remaining = this.from;
          this.sum = 0;
        }
      }
    }
    return output;
  }
}

function muLaw(sample: number): number {
  const magnitude = Math.min(Math.abs(sample), 32635) + 132;
  const exponent = Math.max(0, 24 - Math.clz32(magnitude));
  const mantissa = (magnitude >> (exponent + 3)) & 15;
  return (sample < 0 ? 127 : 255) ^ ((exponent << 4) | mantissa);
}
function fromMuLaw(byte: number): number {
  const code = byte ^ 255;
  const magnitude = (((code & 15) * 8 + 132) << ((code >> 4) & 7)) - 132;
  return code & 128 ? -magnitude : magnitude;
}
function aLaw(sample: number): number {
  const magnitude = sample < 0 ? -sample - 1 : sample;
  const exponent = Math.max(0, 24 - Math.clz32(magnitude));
  const mantissa = (magnitude >> (Math.max(1, exponent) + 3)) & 15;
  return (sample < 0 ? 85 : 213) ^ ((exponent << 4) | mantissa);
}
function fromALaw(byte: number): number {
  const code = byte ^ 85;
  const exponent = (code >> 4) & 7;
  const base = (code & 15) * 16;
  const magnitude = exponent === 0 ? base + 8 : (base + 264) << (exponent - 1);
  return code & 128 ? magnitude : -magnitude;
}

export class GptAudio {
  private readonly input: AudioRate;
  private readonly output: AudioRate;
  constructor(private readonly format: GptAudioFormat = 'pcm24') {
    const { rate } = wireAudio[format];
    this.input = new AudioRate(relayRate, rate);
    this.output = new AudioRate(rate, relayRate);
  }
  encode(samples: Int16Array): string {
    const converted = this.input.convert(samples);
    if (this.format === 'pcm24' || this.format === 'pcm16') return base64(converted);
    const encode = this.format === 'pcmu' ? muLaw : aLaw;
    let binary = '';
    for (const sample of converted) binary += String.fromCharCode(encode(sample));
    return btoa(binary);
  }
  decode(audio: string): Int16Array {
    const binary = atob(audio);
    const pcm = this.format === 'pcm24' || this.format === 'pcm16';
    const width = pcm ? 2 : 1;
    if (!binary.length || binary.length % width) throw new Error('Invalid provider audio');
    const samples = new Int16Array(binary.length / width);
    const expand = this.format === 'pcmu' ? fromMuLaw : fromALaw;
    for (let i = 0; i < samples.length; i++) {
      samples[i] = pcm
        ? binary.charCodeAt(2 * i) | (binary.charCodeAt(2 * i + 1) << 8)
        : expand(binary.charCodeAt(i));
    }
    return this.output.convert(samples);
  }
}
