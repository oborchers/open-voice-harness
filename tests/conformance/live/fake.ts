import { expect } from 'bun:test';
import { offlineSdpAnswer } from '@ovh/core/contracts';
import { FakeLive } from '../../../packages/live/src/fake-live';
import { longMaterial, sdpOffer, type LiveCase } from '../live';

export const fakeCases: LiveCase[] = [
  {
    settings: {},
    ready() {},
    observeInjection({ live, envelope }) {
      expect(live).toBeInstanceOf(FakeLive);
      expect((live as FakeLive).received).toEqual([envelope(longMaterial)]);
    },
    async exercise({ live, peer }, probe) {
      expect(live).toBeInstanceOf(FakeLive);
      await probe('audio', async () => {
        expect(await live.negotiate!(sdpOffer)).toBe(offlineSdpAnswer);
      });
      await probe('tools:none', () => {
        expect(live.capabilities.toolMode).toBe('none');
        expect(peer.urls).toEqual([]);
      });
    },
  },
];
