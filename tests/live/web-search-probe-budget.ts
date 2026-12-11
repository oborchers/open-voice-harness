import type { ModelConfig, ModelHttp } from '@ovh/core/contracts';

/** An up-front reservation using operator-declared price upper bounds. */
export class SearchProbeBudget {
  reservedUsd = 0;
  modelCalls = 0;
  reserve(amount: number): void {
    if (!Number.isFinite(amount) || amount < 0 || this.reservedUsd + amount > 0.1)
      throw new Error('Probe reservation exceeds USD 0.10');
    this.reservedUsd += amount;
  }
  modelHttp(config: ModelConfig, transport: ModelHttp): ModelHttp {
    const inputPrice = config.input_cost_per_token,
      outputPrice = config.output_cost_per_token;
    if (inputPrice === undefined || outputPrice === undefined)
      throw new Error(
        'Probe requires declared input_cost_per_token and output_cost_per_token upper bounds',
      );
    return async (url, init) => {
      if (init?.method !== 'POST' || typeof init.body !== 'string')
        throw new Error('Probe permits only bounded model POST requests');
      if (this.modelCalls >= 2) throw new Error('Probe model call limit reached');
      const body = JSON.parse(init.body) as { max_tokens?: number; max_completion_tokens?: number };
      const output = body.max_tokens ?? body.max_completion_tokens;
      if (!Number.isInteger(output) || output! < 1 || output! > 256)
        throw new Error('Probe output token bound missing');
      // UTF-8 bytes overestimate textual input tokens. Reserve protocol overhead too.
      this.reserve(
        (new TextEncoder().encode(init.body).length + 4096) * inputPrice + output! * outputPrice,
      );
      this.modelCalls++;
      return transport(url, init);
    };
  }
}
