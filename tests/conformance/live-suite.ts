import { fakeCases } from './live/fake';
import { geminiCases } from './live/gemini-live';
import { gptCases } from './live/gpt-live';
import type { LiveCase } from './live';

export const suite = new Map<string, LiveCase[]>([
  ['fake', fakeCases],
  ['gemini-live', geminiCases],
  ['gpt-live', gptCases],
]);

export function requireLiveConformance(ids: Iterable<string>): void {
  for (const id of ids)
    if (!suite.get(id)?.length) throw new Error('Missing Live conformance for ' + id);
}
