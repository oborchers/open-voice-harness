import { expect } from 'bun:test';
import { FakeLive } from '../../../packages/live/src/fake-live';
import { longMaterial, type LiveCase } from '../live';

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
      const fake = live as FakeLive;
      await probe('audio', () => {
        expect(fake.audio).toHaveLength(1);
        expect(fake.audio[0]?.samples).toEqual(new Int16Array(6).fill(0x1234));
      });
      await probe('tools:none', () => {
        expect(live.capabilities.toolMode).toBe('none');
        expect(peer.urls).toEqual([]);
      });
    },
  },
];
