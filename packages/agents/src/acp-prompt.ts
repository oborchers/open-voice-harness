import type { AgentSubmission } from '@ovh/core/contracts';

/** The content blocks of one turn: the task text, then each attachment with its source. */
export function promptContent(input: AgentSubmission) {
  return [
    { type: 'text', text: input.prompt },
    ...(input.attachments ?? []).flatMap(({ attachment, data, external }) => [
      { type: 'text', text: JSON.stringify({ external }) },
      attachment.kind === 'image'
        ? { type: 'image', data, mimeType: attachment.mediaType }
        : {
            type: 'resource',
            resource: { uri: `ovh:${attachment.id}`, mimeType: attachment.mediaType, blob: data },
          },
    ]),
  ];
}
