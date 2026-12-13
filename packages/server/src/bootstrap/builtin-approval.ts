import { externalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { builtinDefinitions } from '@ovh/tools';
import type {
  Call,
  ExternalEnvelope,
  JsonValue,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import type { agentRuntime } from './agents';
import { clock, identity } from '../platform/runtime';

// These tools mutate local state or send model-supplied data to an external service.
export const interactiveBuiltins = new Set(
  builtinDefinitions.filter(({ effect }) => effect !== 'read').map(({ name }) => name),
);

export function builtinApproval(ports: {
  store: Store;
  sessionId: SessionId;
  loaded: { cwd: string; config: { values: RuntimeConfig } };
  control: Pick<ReturnType<typeof agentRuntime>, 'inputs' | 'messages' | 'attention'>;
}) {
  const { store, sessionId, loaded, control } = ports;
  const {
    cwd,
    config: {
      values: { profile },
    },
  } = loaded;
  const { inputs, messages, attention } = control;
  return {
    required: (name: string) =>
      interactiveBuiltins.has(name) && store.approvals.get(cwd, profile.approvals?.mode) === 'ask',
    async ask(
      call: Call,
      tool: { name: string; input: JsonValue },
      signal: AbortSignal,
      respond: (result: ExternalEnvelope) => void,
    ): Promise<boolean> {
      signal.throwIfAborted();
      const requestId = parseId('req', identity.next('req'));
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const abort = () => {
        inputs.expireRequest(requestId);
        resolve(false);
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        inputs.add(
          {
            requestId,
            correlationId: `builtin-tool:${call.id}`,
            source: tool.name,
            kind: 'permission',
            question: profile.strings['builtin_approval_question']!.replaceAll(
              '{tool}',
              () => tool.name,
            ).replaceAll('{folder}', () => cwd),
            details: {
              rawInput: tool.input,
              afterSequence: store.conversations.history(sessionId).at(-1)?.sequence ?? 0,
            },
            options: [
              {
                id: 'allow',
                kind: 'allow_once',
                label: profile.strings['builtin_approval_allow']!,
              },
              { id: 'deny', kind: 'reject_once', label: profile.strings['builtin_approval_deny']! },
            ],
          },
          (answer) => {
            resolve(answer.outcome === 'answered' && answer.optionId === 'allow');
            return Promise.resolve();
          },
        );
        respond(
          externalEnvelope(store, sessionId, {
            id: `approval:${call.id}`,
            source: `tool:${tool.name}`,
            kind: 'tool_result',
            time: clock.now(),
            text: JSON.stringify({ status: 'approval_required', requestId }),
          }),
        );
        return await promise;
      } catch (error) {
        inputs.expireRequest(requestId);
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
    result(result: ExternalEnvelope) {
      messages.announcement(result.id, result.source, result.text, { text: result.text });
      attention.ready('pause');
    },
  };
}
