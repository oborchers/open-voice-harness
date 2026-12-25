/** What enters a model's context stays there. The bounds on the MCP catalog are set here. */

/** One line per tool in a catalog list. */
export const toolSummaryChars = 100;
/** How much of a server's own description the search tool quotes, and for how many servers. */
export const serverAboutChars = 200;
export const serverAboutServers = 8;
/** Connected tools that are declared directly reach the model with every request. */
export const declaredToolBytes = 32768;
/** Vertex documents 128 function declarations and OpenAI reports the same limit. Beyond it a session may not start. */
export const declaredToolsTotal = 128;
