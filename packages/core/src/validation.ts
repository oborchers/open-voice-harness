import * as validators from './generated/validators.js';
import type {
  ConfigLayer,
  HooksLayer,
  RuntimeConfig,
  ConnectionRequest,
  Event,
  ExternalInput,
  Record,
  Session,
  AudioControl,
} from './contracts';

function assertValid<T>(
  validator: (value: unknown) => value is T,
  value: unknown,
  name: string,
): T {
  if (!validator(value)) throw new Error(`Invalid ${name}`);
  return value;
}
export const parseConfig = (value: unknown): ConfigLayer =>
  assertValid(validators.ConfigLayer, value, 'configuration');
export const parseConnection = (value: unknown): ConnectionRequest =>
  assertValid(validators.ConnectionRequest, value, 'connection request');
export const parseEvent = (value: unknown): Event => assertValid(validators.Event, value, 'event');
export const parseSession = (value: unknown): Session =>
  assertValid(validators.Session, value, 'session');
export const parseRecord = (value: unknown): Record =>
  assertValid(validators.Record, value, 'record');
export const parseExternal = (value: unknown): ExternalInput =>
  assertValid(validators.ExternalInput, value, 'external input');

export const parseRuntimeConfig = (value: unknown): RuntimeConfig =>
  assertValid(validators.RuntimeConfig, value, 'effective configuration');
export const parseAudioControl = (value: unknown): AudioControl =>
  assertValid(validators.AudioControl, value, 'audio control');

export const parseHooks = (value: unknown): HooksLayer =>
  assertValid(validators.HooksLayer, value, 'hooks');
