import { expect, test } from 'bun:test';
import { CallNotices } from '../../apps/web/client/call-notices';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const states: string[] = [];
  const notices = new CallNotices({
    scheduler: time.scheduler,
    status: (state) => states.push(state),
  });
  return { time, states, notices };
}

test('the replay warning expires five seconds after readiness, not during recovery', () => {
  const { time, states, notices } = fixture();
  notices.gap(false);
  time.advance(10_000);
  expect(states.at(-1)).toBe('playback_replay_gap');
  notices.connected('ready');
  time.advance(4999);
  expect(states.at(-1)).toBe('playback_replay_gap');
  time.advance(1);
  expect(states.at(-1)).toBe('active');
});

test('speech clears the replay warning and restores a current latency warning', () => {
  const { time, states, notices } = fixture();
  notices.gap(true);
  notices.latency(true, 'active');
  notices.spoken();
  expect(states.at(-1)).toBe('playback_latency_fault');
  expect(time.pending).toBe(0);
  notices.latency(false, 'active');
  expect(states.at(-1)).toBe('active');
});

test('expiry preserves a newer audio or power status and allows later latency warnings', () => {
  for (const status of ['suspended', 'interrupted', 'standby', 'waking']) {
    const { time, states, notices } = fixture();
    notices.gap(true);
    notices.status(status);
    time.advance(5000);
    expect(states.at(-1)).toBe(status);
    notices.latency(true, 'active');
    expect(states.at(-1)).toBe('playback_latency_fault');
  }
});

test('another reconnect restarts the display period and reset cancels expiry', () => {
  const { time, states, notices } = fixture();
  notices.gap(true);
  time.advance(4000);
  notices.status('reconnecting');
  time.advance(5000);
  expect(states.at(-1)).toBe('reconnecting');
  notices.connected('ready');
  time.advance(4000);
  expect(states.at(-1)).toBe('playback_replay_gap');
  notices.reset();
  notices.status('ended');
  time.advance(5000);
  expect(states.at(-1)).toBe('ended');
  notices.connected('profile-ready');
  expect(states.at(-1)).toBe('profile-ready');
  notices.spoken();
  expect(states.at(-1)).toBe('profile-ready');
});
