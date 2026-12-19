import { audioSpec, type LiveEvent } from '@ovh/core/contracts';
import type { GptAudioFormat } from './generated/provider-contracts';
import { base64 } from './protocol';
import { gptProviderEvents } from './provider-events';
import { GptAudio } from './gpt-audio';

interface GptAudioPort {
  generation(): number;
  send(payload: string): boolean | undefined;
  emit(event: LiveEvent): void;
  observeSpeech(): void;
  error(): void;
}

export class GptAudioStream {
  private position = 0;
  private segment = 0;
  private codec = new GptAudio();
  constructor(private readonly port: GptAudioPort) {}
  reset(format?: GptAudioFormat): void {
    this.position = this.segment = 0;
    this.codec = new GptAudio(format);
  }
  receive(audio: string): void {
    const samples = this.codec.decode(audio);
    if (samples.length) this.port.observeSpeech();
    const size = audioSpec.framing.maxFrameSamples;
    for (let offset = 0; offset < samples.length; offset += size) {
      const packet = samples.subarray(offset, offset + size);
      const position = this.position;
      this.position += packet.length;
      this.port.emit({
        type: 'audio',
        providerGen: this.port.generation(),
        segment: this.segment++,
        position,
        audio: base64(packet),
        attribution: 'unknown',
      });
    }
  }
  send(samples: Int16Array): boolean {
    const size = audioSpec.framing.maxFrameSamples;
    for (let offset = 0; offset < samples.length; offset += size) {
      const audio = this.codec.encode(samples.subarray(offset, offset + size));
      if (!audio) continue;
      if (!this.port.send(JSON.stringify({ type: gptProviderEvents.appendInputAudio, audio }))) {
        this.port.error();
        return false;
      }
    }
    return true;
  }
}
