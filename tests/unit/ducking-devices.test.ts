import { expect, test } from 'bun:test';
import { duckingDecision } from '../../apps/web/platform/ducking-devices';

const info = (kind: MediaDeviceKind, deviceId: string, groupId: string) =>
  ({ kind, deviceId, groupId, label: 'Never log this label' }) as MediaDeviceInfo;

test('default policy compares active capture with default output, irrespective of list order', () => {
  const devices = [info('audiooutput', 'other', 'other'), info('audiooutput', 'default', 'shared')];
  expect(duckingDecision(undefined, { groupId: 'shared' }, devices)).toEqual({
    duckingDevices: 'same_group',
    duckingAllowed: true,
    duckingDeviceReason: 'same_group',
  });
  expect(duckingDecision({}, { groupId: 'separate' }, devices)).toMatchObject({
    duckingAllowed: false,
    duckingDeviceReason: 'different_group',
  });
  expect(JSON.stringify(duckingDecision({}, { groupId: 'separate' }, devices))).not.toContain(
    'Never log',
  );
});
test('enumerated active input and first output provide fallback groups', () => {
  const devices = [info('audioinput', 'active', 'a'), info('audiooutput', 'first', 'a')];
  expect(duckingDecision({}, { deviceId: 'active' }, devices).duckingAllowed).toBe(true);
  expect(duckingDecision({}, { deviceId: 'absent' }, devices).duckingDeviceReason).toBe('unknown');
});
test('unknown groups preserve ducking, explicit policies and enabled override the comparison', () => {
  const devices = [info('audiooutput', 'default', 'b')];
  for (const settings of [undefined, {}, { groupId: 'a' }]) {
    expect(duckingDecision({}, settings, []).duckingAllowed).toBe(true);
    expect(duckingDecision({ devices: 'nowhere' }, settings, devices).duckingAllowed).toBe(false);
    expect(duckingDecision({ devices: 'everywhere' }, settings, devices).duckingAllowed).toBe(true);
    expect(duckingDecision({ enabled: false }, settings, devices).duckingAllowed).toBe(false);
  }
  expect(
    duckingDecision({}, { groupId: 'a' }, [info('audiooutput', 'default', '')]).duckingDeviceReason,
  ).toBe('unknown');
});

test('ducking uses the routed speaker or headset instead of the default', () => {
  const devices = [
    info('audiooutput', 'default', 'speakers'),
    info('audiooutput', 'headset', 'headset'),
  ];
  const input = { groupId: 'headset' };
  expect(duckingDecision({}, input, devices, 'headset').duckingAllowed).toBe(true);
  expect(duckingDecision({}, input, devices, '').duckingAllowed).toBe(false);
  expect(duckingDecision({}, input, devices, 'absent').duckingDeviceReason).toBe('unknown');
});
