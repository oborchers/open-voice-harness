/**
 * Play the call player through a media element. An iPhone removes only media stream playback from
 * the microphone. Sound that Web Audio puts out directly comes back as speech of the caller.
 */
export class VoiceElement {
  constructor(
    context: AudioContext,
    player: AudioNode,
    private readonly audio: HTMLAudioElement,
    changed: () => void,
  ) {
    const output = context.createMediaStreamDestination();
    player.disconnect();
    player.connect(output);
    audio.setAttribute('playsinline', '');
    audio.srcObject = output.stream;
    audio.onpause = audio.onplaying = changed;
    // The page captures the microphone, which allows playback without another tap. If the
    // phone refuses, the element stays paused and the call offers to resume the audio.
    void audio.play().catch(changed);
  }
  get paused(): boolean {
    return this.audio.paused;
  }
  resume(): Promise<void> | undefined {
    if (this.paused) return this.audio.play();
  }
  close(): void {
    this.audio.onpause = this.audio.onplaying = null;
    this.audio.pause();
    this.audio.srcObject = null;
  }
}
