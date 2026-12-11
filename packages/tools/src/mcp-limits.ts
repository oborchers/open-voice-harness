import type { JsonValue } from '@ovh/core/contracts';

export const mcpLimits = {
  descriptionBytes: 2048,
  schemaBytes: 32768,
  resultBytes: 65536,
  catalogBytes: 49152,
  responseBytes: 1048576,
  tools: 128,
};
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
export function boundedMcpText(text: string, bytes: number, marker: string): string {
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength <= bytes) return text;
  const suffix = `\n[Truncated ${marker}]`;
  const suffixBytes = new TextEncoder().encode(suffix);
  if (suffixBytes.byteLength > bytes)
    return new TextDecoder().decode(suffixBytes.subarray(0, Math.max(0, bytes)), { stream: true });
  const prefixBytes = Math.max(0, bytes - new TextEncoder().encode(suffix).byteLength);
  return new TextDecoder().decode(encoded.subarray(0, prefixBytes), { stream: true }) + suffix;
}
export function boundedMcpResult(result: JsonValue): JsonValue {
  const bytes = jsonBytes(result);
  if (bytes <= mcpLimits.resultBytes) return result;
  return {
    content: [
      {
        type: 'text',
        text: boundedMcpText(
          JSON.stringify(result),
          Math.floor((mcpLimits.resultBytes - 512) / 2),
          'MCP result',
        ),
      },
    ],
    ...(result && typeof result === 'object' && !Array.isArray(result) && result['isError'] === true
      ? { isError: true }
      : {}),
    truncated: true,
    originalBytes: bytes,
  };
}

/** Catalog size is a description budget. Names and validation schemas stay intact. */
export function compactMcpCatalog<T extends { description?: string | undefined }>(tools: T[]) {
  const originalBytes = jsonBytes(tools);
  const baseBytes = jsonBytes(tools.map((tool) => ({ ...tool, description: '' })));
  const descriptionBytes = Math.min(
    mcpLimits.descriptionBytes,
    Math.max(0, Math.floor((mcpLimits.catalogBytes - baseBytes) / Math.max(1, tools.length)) - 256),
  );
  let shortened = 0;
  const compact = tools.map((tool) => {
    const description = boundedMcpText(tool.description ?? '', descriptionBytes, 'MCP description');
    if (description !== (tool.description ?? '')) shortened++;
    return { ...tool, description };
  });
  return {
    tools: compact,
    diagnostic: {
      originalBytes,
      shortened,
      softLimitExceeded: originalBytes > mcpLimits.catalogBytes,
    },
  };
}
