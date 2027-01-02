/* Generated from schemas/runtime.json. Do not edit. */
export const messageTools = [
  {
    name: 'voice_status',
    description: 'Read voice presence for the conversation resolved for this caller.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: {
          type: 'string',
          pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'Your open task, to ask about its conversation. Omit without one.',
        },
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'Conversation to check. Omit to use the one resolved for you.',
        },
      },
    },
  },
  {
    name: 'call_control',
    description:
      "Control the running call of the selected conversation, only when the user asked for it. hang_up ends it. microphone_off turns off the user's microphone, which cannot be turned on again from here. sound_off and sound_on turn the voice playback off and on. task_updates_off and task_updates_on stop and start, for that call, the short spoken updates on running agent tasks, without touching the sound or any task. accepted is false without a running call, or for the microphone and sound without an attached browser. For those, true means sent to the browser, not confirmed.",
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          enum: [
            'hang_up',
            'microphone_off',
            'sound_off',
            'sound_on',
            'task_updates_off',
            'task_updates_on',
          ],
          description: 'What to do with the running call.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'notify',
    description: 'Queue an external notice.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: {
          type: 'string',
          maxLength: 80,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description:
            "A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.",
        },
        context: {
          type: 'string',
          maxLength: 300,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description:
            "One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.",
        },
        text: {
          type: 'string',
          minLength: 1,
          description: 'The notice in plain words. It may be read aloud.',
        },
        priority: {
          enum: ['now', 'pause', 'silent'],
          description:
            'silent is kept without speaking. pause waits for a pause in the call. now is for urgent task notices; without a task it also waits for a pause.',
        },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, shown with the notice. Omit to use the name of your credential.',
        },
        key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'A later notice with the same key replaces your earlier current one, such as build-status. Omit to keep both.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Unique value of this notice. Repeat it only to retry the same notice. Omit without retries.',
        },
        expires_in: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 2592000,
          description: 'Notice validity in seconds from first acceptance. Omit for no time limit.',
        },
        only_if_active: {
          type: 'boolean',
          description:
            'true rejects the notice unless a voice client is attached to the destination conversation. Omit or false to keep it either way.',
        },
        files: {
          type: 'array',
          items: { type: 'string', pattern: '^upl_[0-9A-HJKMNP-TV-Z]{26}$' },
          minItems: 1,
          maxItems: 10,
          uniqueItems: true,
          description:
            'upl_ IDs of files in the destination conversation to show with the notice, stored there with file_upload first. text describes them. Omit without files.',
        },
        task_id: {
          type: 'string',
          pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'ID of your open task that this belongs to. Omit to send as an authenticated sender without one.',
        },
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Destination conversation, as named in the request. Omit to use the one of your task or the default for you.',
        },
      },
      required: ['text', 'priority'],
    },
  },
  {
    name: 'ask',
    description: 'Ask through voice. Returns a durable handle; answers grant no permission.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: {
          type: 'string',
          maxLength: 80,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description:
            "A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.",
        },
        context: {
          type: 'string',
          maxLength: 300,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description:
            "One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.",
        },
        question: {
          type: 'string',
          minLength: 1,
          description: 'The question in plain words. It may be read aloud.',
        },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Your name, shown with the question. Omit to use the name of your credential.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Unique value of this question. Repeat it only to retry the same question.',
        },
        options: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', description: 'Short ID of this choice, such as yes.' },
              label: { type: 'string', description: 'Words shown for this choice.' },
              kind: {
                type: 'string',
                description: 'Sort of choice, such as answer. An answer grants no permission.',
              },
            },
            required: ['id', 'label'],
          },
          maxItems: 20,
          description: 'Choices to offer. Omit for a free answer.',
        },
        wait_seconds: {
          type: 'number',
          minimum: 0,
          maximum: 25,
          description:
            'How long this call waits for the answer before it returns. Omit or set 0 to return at once.',
        },
        expires_in: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 2592000,
          description: 'Seconds until the question expires. Omit for no time limit.',
        },
        only_if_active: {
          type: 'boolean',
          description:
            'true rejects the question unless a voice client is attached to the destination conversation. Omit or false to keep it either way.',
        },
        task_id: {
          type: 'string',
          pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'ID of your open task that this belongs to. Omit to send as an authenticated sender without one.',
        },
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Destination conversation, as named in the request. Omit to use the one of your task or the default for you.',
        },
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
      properties: {
        message_id: {
          type: 'string',
          pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'msg_ ID that notify or ask returned.',
        },
      },
      required: ['message_id'],
    },
  },
  {
    name: 'messages/cancel',
    description: 'Cooperatively withdraw a message without Tasks support.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        message_id: {
          type: 'string',
          pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'msg_ ID that notify or ask returned.',
        },
      },
      required: ['message_id'],
    },
  },
  {
    name: 'file_upload',
    description:
      'Put a file into a conversation without passing its content through a model. Compute its size in bytes and SHA-256, call this tool, then send the raw bytes to upload_url, for example with curl --data-binary @file. Never give the content as an argument. Declare M4A audio as audio/mp4. Without upload_url the file is already stored. The answer names the conversation_id that gets it. Uploading shows nothing to the user. For the basis of a decision or sheet send basis instead of conversation_id.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Conversation that gets the file, as named in the request. Omit it to use the conversation of your open tasks, else the selected one, and always with basis.',
        },
        basis: {
          type: 'boolean',
          description:
            'true keeps the file with the working folder instead of a conversation, as the basis of a decision or sheet: name its upl_ ID in their refs. Nothing opens and nothing is announced. Do not send conversation_id with it. Omit for a file of a conversation.',
        },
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
          description: 'Your name, stored with the file. Omit to use the name of your credential.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Unique value of this upload. Repeat it only to retry the same upload. Omit without retries.',
        },
      },
      required: ['name', 'media_type', 'size', 'sha256'],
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
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Conversation that holds the file. Omit it for a file that you uploaded with basis.',
        },
        file_id: {
          type: 'string',
          pattern: '^upl_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'upl_ ID of the file.',
        },
      },
      required: ['file_id'],
    },
  },
  {
    name: 'artifact_create',
    description:
      'Put a text on screen in a conversation, to read or copy, instead of speaking it. Name the conversation ID from the request, if it has one. A running call announces it once without its content; then reply in one sentence. ![description](upl_…) shows an image that file_upload stored in that conversation. A file shown with file_id does not open by itself and cannot be edited. Audio and video get a player that never starts by itself and waits during a call; nobody listens to the file for the model, so put what matters into text. HTML must work on its own: it loads no other file and nothing from the internet. A fenced block with the language ovh-steps draws the first such block of a text as a diagram that the user taps through step by step: 2 to 8 "nodes" (lower-case ID: name), 1 to 12 "steps" (title, optional text, up to 4 "flows" as from>to or from>to: name, optional "focus" and "off" lists of node IDs). Example block content: {"nodes":{"you":"You","voice":"OVH voice","mailbox":"Mailbox","session":"Session"},"steps":[{"title":"You say the task","flows":["you>voice: task"]},{"title":"It waits in the mailbox","text":"Until a session takes it.","flows":["voice>mailbox"]},{"title":"A session takes it","flows":["mailbox>session: oldest task"]}]}',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: {
          type: 'string',
          maxLength: 80,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description:
            "A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for everything about that subject. It is shown above the text or file. Omit without one.",
        },
        conversation_id: {
          type: 'string',
          pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$',
          description:
            'Conversation to show it in, as named in the request. Omit it to use the conversation of your open tasks, else the selected one.',
        },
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
            'upl_ ID of a PDF, HTML, audio or video file of this conversation to show instead of a text. A file has one artifact; naming it again returns that one. Omit for a text.',
        },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, shown with the text. Omit to use the name of your credential.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Unique value of this text. Repeat it only to retry. Omit without retries.',
        },
      },
      required: ['title'],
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
        artifact_id: {
          type: 'string',
          pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'art_ ID from the request.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description:
            'For a file: where to continue its document text, the next_offset of the last page. Omit for the first page.',
        },
      },
      required: ['artifact_id'],
    },
  },
  {
    name: 'artifact_open',
    description:
      'Show an existing text in its conversation, at a heading, a passage or a step of its diagram, such as to lead the user through it. It changes nothing and is not announced. The text opens in any case; "place" in the answer says why it did not jump.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        artifact_id: {
          type: 'string',
          pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'art_ ID of the text to show.',
        },
        at: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description:
            'Words of a heading, or a passage of the text that occurs exactly once. Omit to open without a jump, and with step.',
        },
        step: {
          type: 'integer',
          minimum: 1,
          maximum: 12,
          description: 'Step of the diagram, counted from 1. Omit for a passage or for no jump.',
        },
      },
      required: ['artifact_id'],
    },
  },
  {
    name: 'artifact_edit',
    description:
      'Change a shown text in place. A stale revision or a passage that does not match changes nothing and returns the current text. Changes are not announced.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        artifact_id: {
          type: 'string',
          pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'art_ ID of the text to change.',
        },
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
        text: { type: 'string', description: 'The whole new text. Omit when you give edits.' },
        sender: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Your name, shown with the text. Omit to use the name of your credential.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Unique value of this change. Repeat it only to retry. Omit without retries.',
        },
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
      properties: {
        artifact_id: {
          type: 'string',
          pattern: '^art_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'art_ ID of the text or file to delete.',
        },
      },
      required: ['artifact_id'],
    },
  },
];
