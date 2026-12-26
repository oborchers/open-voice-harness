import type { RtcSilence } from './rtc-context';

/**
 * Plays a silent track on an element of its own for as long as a call lasts.
 *
 * iOS Safari starts its audio output only when sound first reaches an element, and about the first
 * 0.8 seconds of that sound are never heard. This silent track starts the output before the voice
 * arrives. It is made in the tap that starts the call, while the page is visible: WebKit stops an
 * element that is not yet audibly playing when the page is hidden. Its element is separate from the
 * voice element, which is muted after an interruption. Sources, measurement and limits:
 * docs/iphone-call-test.md#start-of-playback.
 */
export function rtcSilence(
  context: AudioContext,
  audio: HTMLAudioElement,
  page?: EventTarget,
): RtcSilence {
  const output = context.createMediaStreamDestination();
  const tone = context.createOscillator();
  const mute = context.createGain();
  mute.gain.value = 0;
  tone.connect(mute).connect(output);
  tone.start();
  audio.autoplay = true;
  audio.setAttribute('playsinline', '');
  audio.srcObject = output.stream;
  let playing = false;
  let restarted = false;
  let refusal = '';
  const resume = () =>
    void audio.play().catch((error: unknown) => {
      // The call goes on without it. The reception report names why it did not play.
      refusal = error instanceof DOMException ? error.name : 'Error';
    });
  audio.onplaying = () => {
    playing = true;
    restarted = false;
    refusal = '';
  };
  // The phone pauses it on its own. One restart for each time it played, so that a phone which
  // keeps pausing it cannot make a loop.
  audio.onpause = () => {
    playing = false;
    if (restarted) return;
    restarted = true;
    resume();
  };
  // After a lock screen or another app's sound, the phone may start the voice again by itself.
  const returned = () => {
    if (context.state === 'running') resume();
  };
  context.addEventListener('statechange', returned);
  page?.addEventListener('visibilitychange', resume);
  resume();
  return {
    resume,
    state: () => (playing ? 'playing' : refusal || (audio.paused ? 'paused' : 'starting')),
    close() {
      context.removeEventListener('statechange', returned);
      page?.removeEventListener('visibilitychange', resume);
      audio.onplaying = audio.onpause = null;
      audio.pause();
      audio.srcObject = null;
      tone.stop();
      mute.disconnect();
      output.stream.getTracks().forEach((track) => track.stop());
    },
  };
}
