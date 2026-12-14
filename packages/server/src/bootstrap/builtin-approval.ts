import { externalEnvelope } from '@ovh/core';
import type { PendingInputs, Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { builtinDefinitions } from '@ovh/tools';
import type { EffectApproval, RuntimeConfig, SessionId } from '@ovh/core/contracts';
import { clock, identity } from '../platform/runtime';

// These tools mutate local state or send model-supplied data to an external service.
export const interactiveBuiltins = new Set([
  ...builtinDefinitions.filter(({ effect }) => effect !== 'read').map(({ name }) => name),
  'mcp_task_cancel',
]);

export function builtinApproval(ports: {
  store: Store;
  sessionId: SessionId;
  loaded: { cwd: string; config: { values: RuntimeConfig } };
}): EffectApproval & { bind(inputs: PendingInputs): void } {
  const { store, sessionId, loaded } = ports;
  const { cwd } = loaded;
  const { profile } = loaded.config.values;
  let pending: PendingInputs | undefined;
  return {
    bind(inputs) {
      pending = inputs;
    },
    required: (name: string) =>
      interactiveBuiltins.has(name) && store.approvals.get(cwd, profile.approvals?.mode) === 'ask',
    async ask(callId, tool, { signal, onApprovalOpened }) {
      const inputs = pending;
      if (!inputs || !signal) return 'Tool approval requires an interactive conversation';
      signal.throwIfAborted();
      const requestId = parseId('req', identity.next('req'));
      const { promise, resolve } = Promise.withResolvers<string | undefined>();
      const denied = 'Tool approval was declined or expired';
      const abort = () => {
        inputs.expireRequest(requestId);
        resolve(denied);
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        inputs.add(
          {
            requestId,
            correlationId: `builtin-tool:${callId}`,
            source: tool.name,
            kind: 'permission',
            ...(tool.taskId ? { taskId: tool.taskId } : {}),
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
            resolve(
              answer.outcome === 'answered' && answer.optionId === 'allow' ? undefined : denied,
            );
            return Promise.resolve();
          },
        );
        onApprovalOpened?.(
          externalEnvelope(store, sessionId, {
            id: `approval:${callId}`,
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
  };
}
