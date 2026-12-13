/** Local search providers the settings can configure. MCP search stays in the profile file. */
export const searchChoices = [
  { id: 'brave', label: 'Brave Search', needs: 'key' },
  { id: 'tavily', label: 'Tavily', needs: 'key' },
  { id: 'exa', label: 'Exa', needs: 'key' },
  { id: 'searxng', label: 'SearXNG', needs: 'url' },
] as const;

export const hostedSearch = {
  backend: 'openai-hosted',
  unavailable:
    'Works only with GPT-Live in its standard setup. Use your own search service instead.',
} as const;
