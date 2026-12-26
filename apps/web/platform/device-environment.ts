import type { TimedScheduler } from './audio-clock';
import type { AudioAsset } from './earcons';
import type { ProbabilityModel } from '../audio/detector';
import type { RtcEnvironment } from './rtc';
import { captureMicrophone } from './microphones';
import { loadSilero } from './model';
import { audioAsset } from './assets';

export interface DeviceEnvironment {
  context(): AudioContext;
  microphone(deviceId?: string): Promise<MediaStream>;
  node(context: AudioContext): AudioWorkletNode;
  /** The media element that keeps an iPhone's playback open with a silent track. */
  element(): HTMLAudioElement;
  /** Reports the changes of the page's visibility. */
  page?(): EventTarget;
  model(): Promise<ProbabilityModel>;
  asset: AudioAsset;
  /** The clock of the call sounds. Tests replace the browser's timers with it. */
  scheduler?: TimedScheduler;
  rtc?: RtcEnvironment;
  audioOutput?: string;
  devices?(): Promise<MediaDeviceInfo[]>;
  watchDevices?(changed: () => void): () => void;
}
export const deviceEnvironment: DeviceEnvironment = {
  context() {
    try {
      return new AudioContext({ sampleRate: 24000 });
    } catch {
      return new AudioContext();
    }
  },
  microphone: (deviceId) => captureMicrophone(navigator.mediaDevices, deviceId),
  devices: () => navigator.mediaDevices.enumerateDevices(),
  watchDevices(changed) {
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  },
  node: (context) =>
    new AudioWorkletNode(context, 'ovh-audio', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    }),
  element: () => document.createElement('audio'),
  page: () => document,
  model: loadSilero,
  asset: audioAsset,
};
