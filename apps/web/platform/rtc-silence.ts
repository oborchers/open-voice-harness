import type { RtcSilence } from './rtc-context';

/**
 * Plays a silent track on an element of its own for as long as a media connection lasts.
 *
 * iOS Safari starts its audio output only when sound first reaches an element, and about the first
 * 0.8 seconds of that sound are never heard. This silent track starts the output with the
 * connection, before the voice arrives. Its element is separate from the voice element, which is
 * muted after an interruption. Measurement and its limits:
 * docs/iphone-call-test.md#start-of-playback.
 */
export function rtcSilence(context: AudioContext, audio: HTMLAudioElement): RtcSilence {
  const output = context.createMediaStreamDestination();
  const tone = context.createOscillator();
  const mute = context.createGain();
  mute.gain.value = 0;
  tone.connect(mute).connect(output);
  tone.start();
  audio.autoplay = true;
  audio.setAttribute('playsinline', '');
  audio.srcObject = output.stream;
  // A phone that refuses this refuses the voice too, and the tap that resumes it plays both.
  const resume = () => void audio.play().catch(() => {});
  // After a lock screen or another app's sound, the phone may start the voice again by itself.
  const returned = () => {
    if (context.state === 'running') resume();
  };
  context.addEventListener('statechange', returned);
  resume();
  return {
    resume,
    close() {
      context.removeEventListener('statechange', returned);
      audio.pause();
      audio.srcObject = null;
      tone.stop();
      mute.disconnect();
      output.stream.getTracks().forEach((track) => track.stop());
    },
  };
}
