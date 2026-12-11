import type { ModelStep, ModelTurn } from './generated';

/** One model step only. OVH owns effects, call identity, history and repetition. */
export interface ModelProvider {
  turn(input: ModelTurn, signal: AbortSignal): Promise<ModelStep>;
}
/** Platform supplies HTTP. Adapters never discover credentials or a global fetch. */
export type ModelHttp = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
