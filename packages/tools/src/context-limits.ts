/**
 * What enters a model's context stays there for the rest of its session.
 * Every bound on MCP content on the way in is set here.
 */

/** Larger results enter as their beginning. The rest stays readable by `resultId`. */
export const inlineResultBytes = 16384;
export const excerptChars = 4000;
/** One page of a saved result, read on request. */
export const resultPageChars = 16000;
/** Catalog lists, named descriptions and open task state arrive whole up to this size. */
export const catalogBytes = 65536;
/** One line per tool in a catalog list. */
export const toolSummaryChars = 100;
/** The last named tools keep a direct declaration, which reaches the model with every request. */
export const declaredTools = 16;
export const declaredToolBytes = 32768;
