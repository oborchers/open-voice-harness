import { expect } from 'bun:test';
import type { LiveDelegationSelection, LiveSelectionStatus } from '@ovh/core/contracts';
import { responsesModels } from '../../../packages/live/src/responses-models';
import type { GptSessionUpdate } from '../../../packages/live/src/generated/provider-contracts';
import { GptSessionUpdate as isUpdate } from '../../../packages/live/src/generated/provider-validators';
import type { LiveFixture, LiveProbe } from '../live';

export function update(fixture: LiveFixture, selection: LiveDelegationSelection, id: string) {
  const reported: LiveSelectionStatus[] = [];
  const status = fixture.live.updateDelegation!(selection, id, (item) => reported.push(item));
  return { status, reported };
}

export function outgoing(fixture: LiveFixture, id: string): GptSessionUpdate {
  const event: unknown = JSON.parse(fixture.peer.sent.at(-1)!);
  expect(isUpdate(event)).toBe(true);
  if (!isUpdate(event)) throw new Error('Last command was not a Responses session.update');
  expect(event.event_id).toBe('delegation_update_' + id);
  return event;
}

export function accept(fixture: LiveFixture, id: string) {
  fixture.peer.receive({ type: 'session.updated', client_event_id: 'delegation_update_' + id });
}

export function reject(fixture: LiveFixture, id: string, late = false) {
  fixture.peer.receive({
    type: 'error',
    error: {
      type: 'invalid_request_error',
      code: late ? 'responses_validation_failed' : 'unsupported_setting',
      client_event_id: 'delegation_update_' + id,
      message: 'Fixture rejected the backend settings.',
    },
  });
}

export async function verifyBackendModels(fixture: LiveFixture, probe: LiveProbe) {
  const verify = async (selection: Required<LiveDelegationSelection>, id: string) => {
    const { status, reported } = update(fixture, selection, id);
    expect(outgoing(fixture, id)).toEqual({
      type: 'session.update',
      event_id: 'delegation_update_' + id,
      session: {
        delegation: {
          type: 'responses',
          responses: {
            model: selection.model,
            reasoning: { effort: selection.reasoningEffort, summary: 'concise' },
          },
        },
      },
    });
    accept(fixture, id);
    expect(await status).toBe('applied');
    expect(reported.at(-1)).toEqual({ ...selection, changeId: id, status: 'applied' });
  };
  for (const { id, efforts } of responsesModels) {
    await probe('responses-backend:' + id, async () => {
      for (const effort of efforts) {
        await verify({ model: id, reasoningEffort: effort }, id + '_' + effort);
      }
    });
  }
  await verify({ model: 'gpt-6-luna', reasoningEffort: 'max' }, 'restore_backend');
}

export async function verifyClientUpdate(fixture: LiveFixture) {
  const sends = fixture.peer.sent.length;
  const { status } = update(fixture, { model: 'gpt-6-luna' }, 'client_mode');
  expect(await status).toBe('next-call');
  expect(fixture.peer.sent).toHaveLength(sends);
}
