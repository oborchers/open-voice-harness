import { expect, test } from 'bun:test';
import { mcpFailureEvidence } from '../../packages/tools/src/mcp-observation';
import { McpBackoff } from '../../packages/tools/src/mcp-client-support';

test('unclassified causes stay unknown without exception text, while local backoff and timeout stay distinct', () => {
  expect(mcpFailureEvidence(new Error('synthetic credential must not appear'))).toEqual({
    reason: 'unknown',
    errorClass: 'exception',
  });
  expect(mcpFailureEvidence('synthetic unknown cause')).toEqual({
    reason: 'unknown',
    errorClass: 'unknown',
  });
  expect(mcpFailureEvidence(new DOMException('synthetic timeout', 'TimeoutError'))).toEqual({
    reason: 'timeout',
    errorClass: 'timeout',
  });
  expect(mcpFailureEvidence(new McpBackoff('synthetic backoff'))).toEqual({
    reason: 'backoff',
    errorClass: 'exception',
  });
});
