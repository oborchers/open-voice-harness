/** What enters a model's context stays there. The bounds on the MCP catalog are set here. */

/** One line per tool in a catalog list. */
export const toolSummaryChars = 100;
/** The first sentence of a skill in the overview that every model gets. */
export const skillSummaryChars = 80;
/** The sentence of that overview that says when the skill applies. */
export const skillWhenChars = 120;
/** Names in one page of the skill list. */
export const skillNamesPage = 100;
/** How much of a server's own description the search tool quotes, and for how many servers. */
export const serverAboutChars = 200;
export const serverAboutServers = 8;
/** Connected tools that are declared directly reach the model with every request. */
export const declaredToolBytes = 32768;
/** Vertex documents 128 function declarations and OpenAI reports the same limit. Beyond it a session may not start. */
export const declaredToolsTotal = 128;
/** Matches of a search that come with their full description and arguments. */
export const searchHits = 5;
/** Skills that a search for tools names beside them. */
export const skillHitsBesideTools = 3;
/** A search without a match lists all names while they are this few. */
export const searchListedNames = 40;
/** How long a search waits for a catalog that is not there yet, in milliseconds. */
export const searchLoadWait = 3000;
