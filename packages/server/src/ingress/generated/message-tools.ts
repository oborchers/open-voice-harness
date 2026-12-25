/* Generated from schemas/runtime.json. Do not edit. */
export const messageTools = [
  {
    name: 'voice_status',
    description: 'Read voice presence for the conversation resolved for this caller.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
    },
  },
  {
    name: 'call_control',
    description:
      "Control the running call of the selected conversation, only when the user asked for it. hang_up ends it. microphone_off turns off the user's microphone, which cannot be turned on again from here. sound_off and sound_on turn the voice playback off and on. accepted is false without a running call, or for the microphone and sound without an attached browser. For those, true means sent to the browser, not confirmed.",
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { action: { enum: ['hang_up', 'microphone_off', 'sound_off', 'sound_on'] } },
      required: ['action'],
    },
  },
  {
    name: 'notify',
    description:
      'Queue an external notice. Supply the ID of your open task, or send as an authenticated sender without one. files shows files of the destination conversation with it: store them there with file_upload first.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', minLength: 1 },
        priority: { enum: ['now', 'pause', 'silent'] },
        sender: { type: 'string', minLength: 1, maxLength: 200 },
        key: { type: 'string', minLength: 1, maxLength: 200 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        expires_in: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 2592000,
          description:
            'Notice validity in seconds from first acceptance. If omitted, the notice has no time limit.',
        },
        shared_topic: {
          type: 'string',
          minLength: 1,
          maxLength: 160,
          description:
            'Optional topic tag for filtering notices in the working folder inbox. Setting a tag requires a notice without a task ID. Untagged authorized notices remain discoverable.',
        },
        only_if_active: {
          type: 'boolean',
          description:
            'Require an attached voice client in the destination conversation when accepting this message.',
        },
        files: {
          type: 'array',
          items: { type: 'string', pattern: '^upl_[0-9A-HJKMNP-TV-Z]{26}$' },
          minItems: 1,
          maxItems: 10,
          uniqueItems: true,
          description:
            'Files of the destination conversation to show with the notice. text describes them.',
        },
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
      required: ['text', 'priority'],
    },
  },
  {
    name: 'ask',
    description:
      'Ask through voice. Supply the ID of your open task, or send as an authenticated sender without one. Returns a durable handle; answers grant no permission.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        question: { type: 'string', minLength: 1 },
        sender: { type: 'string', minLength: 1, maxLength: 200 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        options: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              kind: { type: 'string' },
            },
            required: ['id', 'label'],
          },
          maxItems: 20,
        },
        wait_seconds: { type: 'number', minimum: 0, maximum: 25 },
        expires_in: { type: 'number', exclusiveMinimum: 0, maximum: 2592000 },
        only_if_active: {
          type: 'boolean',
          description:
            'Require an attached voice client in the destination conversation when accepting this message.',
        },
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
      required: ['question', 'idempotency_key'],
    },
  },
  {
    name: 'messages/get',
    description: 'Poll a durable message and its answer without Tasks support.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { message_id: { type: 'string', pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$' } },
      required: ['message_id'],
    },
  },
  {
    name: 'messages/cancel',
    description: 'Cooperatively withdraw a message without Tasks support.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { message_id: { type: 'string', pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$' } },
      required: ['message_id'],
    },
  },
  {
    name: 'file_upload',
    description:
      'Put a file into a conversation without passing its content through a model. Compute its size in bytes and SHA-256, call this tool, then send the raw bytes to upload_url, for example with curl --data-binary @file. Never give the content as an argument. Without upload_url the file is already stored. Uploading shows nothing to the user.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
        name: { type: 'string', minLength: 1, maxLength: 255, description: 'File name to show.' },
        media_type: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'MIME type, such as image/png.',
        },
        size: { type: 'integer', minimum: 1, description: 'Exact number of bytes.' },
        sha256: {
          type: 'string',
          pattern: '^[0-9a-f]{64}$',
          description: 'SHA-256 of the bytes in lowercase hexadecimal.',
        },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, stored with the file. Without it, the name of your credential.',
        },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
      required: ['conversation_id', 'name', 'media_type', 'size', 'sha256'],
    },
  },
  {
    name: 'file_download',
    description:
      'Get the name, type, size and a download_url for a file of a conversation. Fetch the bytes from download_url, for example with curl -o name, within 10 minutes.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
        file_id: { type: 'string', pattern: '^upl_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
      required: ['conversation_id', 'file_id'],
    },
  },
  {
    name: 'artifact_create',
    description:
      'Put a text on screen in a conversation, to read or copy, instead of speaking it. Use the conversation ID from the request. A running call announces it once without its content; then reply in one sentence. ![description](upl_…) shows an image that file_upload stored in that conversation. file_id shows a PDF or HTML file that file_upload stored there, with text as its summary; it does not open by itself and cannot be edited. HTML must work on its own: it loads no other file and nothing from the internet.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
        title: {
          type: 'string',
          minLength: 1,
          pattern: '\\S',
          description: 'Short heading of the text.',
        },
        text: {
          type: 'string',
          description:
            'Markdown text to show. With file_id it is the summary of the file and may be left out.',
        },
        file_id: {
          type: 'string',
          pattern: '^upl_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'A PDF or HTML file of this conversation to show instead of a text. A file has one artifact; naming it again returns that one.',
        },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, shown with the text. Without it, the name of your credential.',
        },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
      required: ['conversation_id', 'title'],
    },
  },
  {
    name: 'artifact_read',
    description:
      'Read a shown text and its revision by the artifact ID from the request. For a file it returns the file ID, the summary and one page of its document text.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        artifact_id: { type: 'string', pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$' },
        offset: {
          type: 'integer',
          minimum: 0,
          description:
            'For a file: where to continue its document text, the next_offset of the last page.',
        },
      },
      required: ['artifact_id'],
    },
  },
  {
    name: 'artifact_edit',
    description:
      'Change a shown text in place: edits replace passages, text replaces all of it. A stale revision or a passage that does not match changes nothing and returns the current text. Changes are not announced.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        artifact_id: { type: 'string', pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$' },
        revision: { type: 'integer', minimum: 1, description: 'The revision you read.' },
        edits: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              old: {
                type: 'string',
                description: 'Exact passage of the current text. It must occur exactly once.',
              },
              new: { type: 'string', description: 'What takes its place.' },
            },
            required: ['old', 'new'],
          },
          description: 'Passages to replace, all or none. Give exactly one of edits and text.',
        },
        text: { type: 'string', description: 'The whole new text.' },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, shown with the text. Without it, the name of your credential.',
        },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
      },
      required: ['artifact_id', 'revision'],
    },
  },
  {
    name: 'artifact_delete',
    description:
      'Delete a shown text or file for good, only when the user asked for it. Images that a text shows stay. Deleting a file artifact deletes the file everywhere.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { artifact_id: { type: 'string', pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$' } },
      required: ['artifact_id'],
    },
  },
];
