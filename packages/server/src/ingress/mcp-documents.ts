import {
  Conflict,
  DocumentMissing,
  parseDocumentFinish,
  parseDocumentPut,
  parseDocumentRead,
  type Author,
} from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type { DocumentDesk } from './document-api';
import { reply } from './mcp-artifacts';
import { McpError, object } from './mcp-task';

export const documentToolName = (name: unknown): boolean =>
  typeof name === 'string' && name.startsWith('document_');

function run(
  { documents, folder }: DocumentDesk,
  name: unknown,
  args: Record<string, unknown>,
  author: Author,
): Record<string, unknown> {
  const reader = { principal: author.principal };
  switch (name) {
    case 'document_put':
      return reply(documents.put(folder, parseDocumentPut(args), author));
    case 'document_read': {
      const query = parseDocumentRead(args);
      if (query.id) return reply(documents.get(folder, query.id, reader));
      return reply(documents.list(folder, query, reader));
    }
    case 'document_finish':
      return reply(documents.finish(folder, parseDocumentFinish(args), reader));
    default:
      throw new McpError(-32602, 'Unknown tool');
  }
}

/** A refusal comes back as a tool result, so that the agent reads why. */
export function callDocumentTool(
  desk: DocumentDesk,
  params: Record<string, unknown>,
  author: Author,
  rejected: (error: unknown) => void,
): Record<string, unknown> {
  try {
    return run(desk, params['name'], object(params['arguments']), author);
  } catch (error) {
    rejected(error);
    if (error instanceof DocumentMissing)
      return reply({ code: 'not_found', error: error.message }, true);
    if (error instanceof InputError || error instanceof Conflict)
      return reply({ error: error.message }, true);
    throw error;
  }
}
