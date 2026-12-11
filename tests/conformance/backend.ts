import { conversationId } from '@ovh/core';
import { expect, test } from 'bun:test';
import type { AgentBackend, AgentSubmission } from '@ovh/core/contracts';
import { assertGuaranteeClaim } from './guarantees';
import type { EffectEvidence } from './guarantees';

/** Instantiate this shared suite for every adapter using a controllable peer. */
export interface BackendProbe {
  backend: AgentBackend;
  submission: AgentSubmission;
  connect(): Promise<void>;
  submissions(): number;
  loseAfterEffect(): Promise<void>;
  restore(): Promise<AgentBackend>;
  effectProof?: () => Promise<EffectEvidence>;
}
export function backendConformance(name: string, create: () => BackendProbe): void {
  test(`${name}: retries preserve acceptance and dispatch only once`, async () => {
    const probe = create();
    try {
      await probe.connect();
      const first = await probe.backend.submit(probe.submission);
      expect(first).toMatchObject({ taskId: probe.submission.taskId, state: 'accepted' });
      if (first.startState === 'confirmed') expect(first.backendSessionId?.trim()).toBeTruthy();
      expect(await probe.backend.submit(probe.submission)).toEqual(first);
      expect(probe.submissions()).toBe(1);
      expect(await probe.backend.cancel(first.taskId)).toBe('requested');
      expect(await probe.backend.status(first.taskId)).not.toBe('cancelled');
    } finally {
      probe.backend.close();
    }
  });
  test(`${name}: crash after an effect does not repeat submission or claim completion`, async () => {
    const probe = create();
    try {
      await probe.connect();
      await probe.backend.submit(probe.submission);
      expect(probe.submissions()).toBe(1);
      await probe.loseAfterEffect();
      const restored = await probe.restore();
      try {
        expect(await restored.status(probe.submission.taskId)).toBe('unknown');
        expect(probe.submissions()).toBe(1);
        if (restored.operations) {
          const result = await restored.operations.reconcile({
            taskId: probe.submission.taskId,
            conversationId:
              probe.submission.conversationId ?? conversationId(probe.submission.sessionId),
            backendReference: 'test-reference',
            backendGen: restored.backendGen,
          });
          expect(result.effectOutcome).toBe('unknown');
          expect(probe.submissions()).toBe(1);
        }
      } finally {
        restored.close();
      }
    } finally {
      probe.backend.close();
    }
  });
  test(`${name}: declared effect guarantee matches independent peer evidence`, async () => {
    const probe = create();
    try {
      await probe.connect();
      const proof = await probe.effectProof?.();
      assertGuaranteeClaim(probe.backend.capabilities.effectGuarantee ?? 'opaque', proof);
    } finally {
      probe.backend.close();
    }
  });
}
