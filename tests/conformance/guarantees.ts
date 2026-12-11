import type { EffectGuarantee } from '@ovh/core/contracts';

/** Counts come from the test peer and journal instrumentation, never backend declarations. */
export interface EffectEvidence {
  effects: number;
  reportedEffects: number;
  journaledBefore: number;
  authorizedBefore: number;
  deniedAttempts: number;
  deniedEffects: number;
}
export function assertGuaranteeClaim(guarantee: EffectGuarantee, proof?: EffectEvidence): void {
  if (guarantee === 'opaque') return;
  if (!proof || proof.effects < 1 || proof.reportedEffects !== proof.effects)
    throw new Error('Backend guarantee lacks observed effect evidence');
  if (
    guarantee === 'gated' &&
    (proof.journaledBefore !== proof.effects ||
      proof.authorizedBefore !== proof.effects ||
      proof.deniedAttempts < 1 ||
      proof.deniedEffects !== 0)
  )
    throw new Error('Backend guarantee lacks enforced gate evidence');
}
