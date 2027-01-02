import { parseFileLookup, parseFileUpload } from '@ovh/core';
import type { ArtifactSender } from './artifact-client';
import { fileMissing, type ClientFiles } from './file-client';
import { reply, withKey } from './mcp-artifacts';
import { object } from './mcp-task';

export const fileToolName = (name: unknown): boolean =>
  name === 'file_upload' || name === 'file_download';

export async function callFileTool(
  files: ClientFiles,
  params: Record<string, unknown>,
  context: { sender: ArtifactSender; key: string; host: string },
): Promise<Record<string, unknown>> {
  const args = object(params['arguments']);
  if (params['name'] === 'file_upload') {
    const input = parseFileUpload(withKey(args, context.key));
    return reply(await files.upload(context.sender, input, context.host));
  }
  const found = files.download(parseFileLookup(args), context.host, context.sender.principal);
  return found ? reply(found) : reply({ code: 'not_found', error: fileMissing }, true);
}
