export const invalidResponsesSettings = [
  {
    responsesModel: 'gpt-6-luna',
    options: { responses: { reasoning: { effort: 'minimal' } } },
  },
  {
    responsesModel: 'gpt-6.3-astra',
    options: { responses: { reasoning: { effort: 'none' } } },
  },
] as const;
