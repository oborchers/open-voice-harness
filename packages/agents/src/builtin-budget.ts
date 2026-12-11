import type {
  BuiltinLimits,
  BuiltinUsage,
  ModelCapabilities,
  ModelStep,
  ModelTurn,
} from '@ovh/core/contracts';
import { BuiltinFailure } from './builtin-state';

export class BuiltinBudget {
  readonly usage: BuiltinUsage;
  constructor(
    readonly capabilities: ModelCapabilities,
    private readonly limits: BuiltinLimits,
  ) {
    this.usage = {
      totalTokens: 0,
      prunedOutputs: 0,
      compactions: 0,
      ...(capabilities.contextWindowTokens
        ? { contextWindowTokens: capabilities.contextWindowTokens }
        : {}),
      ...(capabilities.warning ? { warning: capabilities.warning } : {}),
      ...(capabilities.inputCostPerToken !== undefined &&
      capabilities.outputCostPerToken !== undefined
        ? { costUsd: 0 }
        : {}),
    };
    if (limits.maxCostUsd !== undefined && this.usage.costUsd === undefined)
      throw new BuiltinFailure('cost_metadata_unavailable');
  }
  check(): void {
    if (this.limits.maxTokens !== undefined && this.usage.totalTokens >= this.limits.maxTokens)
      throw new BuiltinFailure('token_limit');
    if (this.limits.maxCostUsd !== undefined && this.usage.costUsd! >= this.limits.maxCostUsd)
      throw new BuiltinFailure('cost_limit');
  }
  observe(step: ModelStep): void {
    this.usage.totalTokens += step.tokens ?? (step.inputTokens ?? 0) + (step.outputTokens ?? 0);
    delete this.usage.inputTokens;
    delete this.usage.outputTokens;
    delete this.usage.contextUsageRatio;
    if (step.inputTokens !== undefined) {
      this.usage.inputTokens = step.inputTokens;
      this.usage.outputTokens = step.outputTokens ?? 0;
      if (this.capabilities.contextWindowTokens)
        this.usage.contextUsageRatio =
          (step.inputTokens + (step.outputTokens ?? 0)) / this.capabilities.contextWindowTokens;
    } else this.usage.warning = 'Provider token usage unavailable; context pressure is unknown.';
    if (this.usage.costUsd !== undefined) {
      if (step.inputTokens === undefined || step.outputTokens === undefined) {
        if (this.limits.maxCostUsd !== undefined)
          throw new BuiltinFailure('cost_usage_unavailable');
        delete this.usage.costUsd;
      } else
        this.usage.costUsd +=
          step.inputTokens * this.capabilities.inputCostPerToken! +
          step.outputTokens * this.capabilities.outputCostPerToken!;
    }
    this.check();
  }
  outputSettings(contextChanged = false): Pick<ModelTurn, 'maxOutputTokens'> {
    const values = [
      this.capabilities.maxOutputTokens,
      this.limits.maxOutputTokens,
      this.limits.maxTokens === undefined
        ? undefined
        : this.limits.maxTokens - this.usage.totalTokens,
      contextChanged ||
      this.capabilities.contextWindowTokens === undefined ||
      this.usage.inputTokens === undefined
        ? undefined
        : Math.max(1, this.capabilities.contextWindowTokens - this.usage.inputTokens),
    ].filter((value): value is number => value !== undefined);
    return values.length ? { maxOutputTokens: Math.min(...values) } : {};
  }
}
