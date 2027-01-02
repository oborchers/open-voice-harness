/* Generated from schemas/runtime.json. Do not edit. */
export const documentTools = [
  {
    name: 'document_put',
    description:
      'Publish a sheet for the user to read, such as a morning briefing, in Markdown, that belongs to no conversation. Only text is required. Give it a series when later issues should replace it; without edition you get a new one. It shows on the canvas and stays until you or the user finish it. A sheet that only shows what a decision rests on takes basis, and the decision names its doc_ ID in refs; a sheet named there never shows on its own. A new edition of the series replaces the current one. The same edition with new content changes it; a finished or replaced edition cannot be published again. Name decisions in refs instead of copying their questions: the user sees their state. To ask something, use decision_put.',
    inputSchema: {
      description: 'A sheet of a series that belongs to the working folder, not to a conversation.',
      type: 'object',
      additionalProperties: false,
      properties: {
        series: {
          type: 'string',
          description:
            'Stable name of the series, such as morning-brief, whose issues replace each other. Omit for a sheet of its own.',
          minLength: 1,
          maxLength: 200,
        },
        edition: {
          type: 'string',
          description:
            'This issue of the series, such as a date. Omit for a new issue: the reply names it.',
          minLength: 1,
          maxLength: 200,
        },
        title: {
          type: 'string',
          description: 'Short heading. Omit to show the name of the series, else the first line.',
          minLength: 1,
          maxLength: 1000,
        },
        text: { type: 'string', description: 'Markdown text.', minLength: 1 },
        refs: {
          type: 'array',
          items: {
            type: 'string',
            description: 'A decision key, a dec_ ID or the upl_ ID of a file to show.',
            minLength: 1,
            maxLength: 200,
          },
          description:
            'Decisions that the text is about, which show with their state, so do not copy their questions, and upl_ files that you uploaded with basis, which show under the text. Omit without one.',
        },
        basis: {
          type: 'boolean',
          description:
            'true for a sheet that only shows what a decision rests on: it never shows on its own, also not before the decision arrives. Name its doc_ ID in the refs of the decision. Omit for a sheet to read.',
        },
        topic: {
          type: 'string',
          maxLength: 80,
          pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$',
          description: 'A short, stable name of the subject. Omit without one.',
        },
        area: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            "The part of the user's life or work that this belongs to, such as Business or Private. Use a name that the reply lists beside a topic. Omit without one.",
        },
        sender: {
          type: 'string',
          description:
            'Your name, shown with what you send. Omit to use the name of your credential.',
          minLength: 1,
          maxLength: 200,
        },
        host: {
          type: 'string',
          description: 'Name of the machine you run on. Omit if it does not matter.',
          minLength: 1,
          maxLength: 200,
        },
        request_id: {
          type: 'string',
          description:
            'Unique value of this call. Repeat it only to retry the same call. Omit without retries.',
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'document_read',
    description:
      'Read the documents that you published, for example whether the user has seen one: state finished. With id: that document. With series: its newest issue. Without both: every current one.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: {
          type: 'string',
          pattern: '^doc_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'Read this one document. Omit to list.',
        },
        series: {
          type: 'string',
          description:
            'List the newest issue of this series, whatever its state. Omit to list every current document.',
          minLength: 1,
          maxLength: 200,
        },
        edition: {
          type: 'string',
          description: 'With series: list this issue. Omit for the newest one.',
          minLength: 1,
          maxLength: 200,
        },
        cursor: {
          type: 'string',
          description: 'next of the last reply. Omit to start at the newest.',
          maxLength: 80,
        },
      },
    },
  },
  {
    name: 'document_finish',
    description:
      'Take a document that you published away everywhere, once it is done with. Name its id, or its series and edition: a newer issue stays.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: {
          type: 'string',
          pattern: '^doc_[0-9A-HJKMNP-TV-Z]{26}$',
          description: 'The document. Over REST the path names it. Omit with series and edition.',
        },
        series: {
          type: 'string',
          description: 'Series of the document. Omit with id.',
          minLength: 1,
          maxLength: 200,
        },
        edition: {
          type: 'string',
          description: 'Issue that is done. A newer issue stays. Omit with id.',
          minLength: 1,
          maxLength: 200,
        },
        request_id: {
          type: 'string',
          description:
            'Unique value of this call. Repeat it only to retry the same call. Omit without retries.',
          minLength: 1,
          maxLength: 200,
        },
      },
    },
  },
];
