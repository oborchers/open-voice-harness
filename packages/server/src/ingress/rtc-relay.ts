import type {
  AudioControl,
  ClientLink,
  LiveAdapter,
  LiveEvent,
  Session,
} from '@ovh/core/contracts';
import { AudioFrameError } from './audio-channel';

export class RtcRelay {
  private offerGeneration: number | undefined;
  constructor(
    private readonly options: {
      live: LiveAdapter;
      state(): { session: Session; active: boolean; link: ClientLink | undefined };
      disconnected(): void;
      retry(): void;
      startup(phase: 'offer_received' | 'answer_sent'): void;
      send(data: string): void;
    },
  ) {}
  event(event: LiveEvent): void {
    if (event.type === 'rtc.offer_requested') this.offerGeneration = event.providerGen;
    if (event.type === 'rtc.disconnected') this.options.disconnected();
  }
  control(control: AudioControl, link: ClientLink): boolean {
    if (control.type === 'webrtc_failed') {
      const { session, active } = this.options.state();
      if (active && this.options.live.negotiate && control.playbackEpoch === session.playbackEpoch)
        this.options.retry();
      return true;
    }
    if (control.type === 'provider_event') {
      this.options.live.providerEvent?.(control.connection, control.data, control.more === true);
      return true;
    }
    if (control.type !== 'webrtc_offer') return false;
    const o = this.options,
      state = o.state();
    if (
      control.playbackEpoch !== state.session.playbackEpoch ||
      !o.live.negotiate ||
      this.offerGeneration !== state.session.providerGen
    )
      throw new AudioFrameError('WebRTC offer is out of sequence');
    this.offerGeneration = undefined;
    const generation = state.session.providerGen;
    o.startup('offer_received');
    let sent = false;
    const answer = (sdp: string) => {
      const current = o.state();
      if (
        sent ||
        !current.active ||
        generation !== current.session.providerGen ||
        link !== current.link
      )
        return;
      sent = true;
      o.startup('answer_sent');
      o.send(
        JSON.stringify({
          type: 'connection',
          reason: 'webrtc_answer',
          providerGen: generation,
          sdp,
        }),
      );
    };
    void o.live
      .negotiate(control.sdp, answer)
      .then(answer)
      .catch(() => {
        const current = o.state();
        if (current.active && generation === current.session.providerGen) o.retry();
      });
    return true;
  }
}
