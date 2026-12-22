/**
 * What enters a model's context stays there for the rest of its session.
 * Every bound on MCP content on the way in is set here.
 */

/**
 * MCP results up to this size arrive whole. Profiles override it with
 * `profile.tools.mcp_inline_bytes`; zero turns shortening off up to `wholeBytes`.
 */
export const inlineResultBytes = 32768;
/** A shortened result keeps this much of its text, half from the start and half from the end. */
export const excerptChars = 16000;
/** One page of a saved result, read on request. */
export const resultPageChars = 16000;
/** Catalog lists, named descriptions and open task state arrive whole up to this size. */
export const wholeBytes = 65536;
/** One line per tool in a catalog list. */
export const toolSummaryChars = 100;
/** The last named tools keep a direct declaration, which reaches the model with every request. */
export const declaredTools = 16;
export const declaredToolBytes = 32768;
