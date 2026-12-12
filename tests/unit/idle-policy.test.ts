import { expect, test } from 'bun:test';
import { IdlePolicy } from '@ovh/core';
import type { IdleCapabilities } from '@ovh/core/contracts';
import { gptLiveCapabilities } from '@ovh/live';

const caps = gptLiveCapabilities.idleCapabilities!;
const input = {
  quietSeconds: 15,
  busy: false,
  away: false,
  standby: false,
  canStandby: false,
  canDetect: true,
};
test('idle decisions use declared capabilities, profile prices, work and thresholds', () => {
  expect(new IdlePolicy(caps, { policy: 'auto' }).decide(input)).toBe('closed');
  expect(
    new IdlePolicy(
      { ...caps, activeBilling: { ...caps.activeBilling, perMinute: 0 } },
      { policy: 'auto' },
    ).decide(input),
  ).toBe('active');
  expect(new IdlePolicy(undefined).decide(input)).toBe('active');
  expect(new IdlePolicy(caps, { policy: 'auto' }).decide({ ...input, busy: true })).toBe('active');
  expect(new IdlePolicy(caps, { policy: 'active' }).decide(input)).toBe('active');
  expect(new IdlePolicy(caps, { policy: 'auto', activeMaxPerMinute: 0.1 }).decide(input)).toBe(
    'active',
  );
  expect(
    new IdlePolicy(
      { ...caps, activeBilling: { ...caps.activeBilling, perMinute: null } },
      { policy: 'auto' },
    ).decide(input),
  ).toBe('closed');
  expect(new IdlePolicy(caps, { policy: 'auto' }).decide({ ...input, quietSeconds: 14 })).toBe(
    'active',
  );
  expect(new IdlePolicy(caps, { policy: 'auto' }).decide({ ...input, canDetect: false })).toBe(
    'active',
  );
  expect(
    new IdlePolicy(caps, { policy: 'auto' }).decide({
      ...input,
      quietSeconds: 5,
      away: true,
      canDetect: false,
    }),
  ).toBe('closed');
  expect(
    new IdlePolicy(caps, { policy: 'auto', awayAfterSeconds: 10 }).decide({
      ...input,
      quietSeconds: 5,
      away: true,
    }),
  ).toBe('active');
  expect(new IdlePolicy(caps, { policy: 'auto', closeAfterSeconds: 30 }).decide(input)).toBe(
    'active',
  );
  for (const change of [
    { reopen: 'unverified' },
    { restoration: 'none' },
  ] as Partial<IdleCapabilities>[])
    expect(new IdlePolicy({ ...caps, ...change }, { policy: 'auto' }).decide(input)).toBe('active');
});
test('standby needs an operation and speech wake, message wake remains separate', () => {
  const standby: IdleCapabilities = {
    ...caps,
    standby: 'supported',
    speechWake: 'supported',
    reopen: 'unsupported',
  };
  const policy = new IdlePolicy(standby, { policy: 'auto' });
  expect(policy.decide({ ...input, canStandby: true })).toBe('standby');
  expect(policy.decide({ ...input, canStandby: true, standby: true })).toBe('active');
  expect(policy.decide(input)).toBe('active');
  expect(policy.decide({ ...input, quietSeconds: 4, canStandby: true })).toBe('active');
  expect(
    new IdlePolicy(standby, { policy: 'auto', standbyAfterSeconds: 20 }).decide({
      ...input,
      canStandby: true,
    }),
  ).toBe('active');
  expect(
    new IdlePolicy({ ...standby, speechWake: 'unverified' }, { policy: 'auto' }).decide({
      ...input,
      canStandby: true,
    }),
  ).toBe('active');
  expect(policy.message(true)).toBe('queued');
  expect(policy.message(false)).toBe('inject');
  expect(new IdlePolicy({ ...standby, messageWake: 'supported' }).message(true)).toBe('inject');
  expect(new IdlePolicy(caps, { policy: 'auto' }).message(true)).toBe('reopen');
  expect(new IdlePolicy(undefined).message(true)).toBe('queued');
});

test('active policy stays open unless a silence limit is configured', () => {
  const policy = new IdlePolicy(undefined);
  expect(policy.decide({ ...input, quietSeconds: 30, canDetect: false })).toBe('active');
  expect(policy.decide({ ...input, quietSeconds: 6000, canDetect: false })).toBe('active');
  expect(
    new IdlePolicy(undefined, { safetyCloseAfterSeconds: 600 }).decide({
      ...input,
      quietSeconds: 600,
      canDetect: false,
    }),
  ).toBe('timeout');
  expect(policy.decide({ ...input, quietSeconds: 601, busy: true })).toBe('active');
});
