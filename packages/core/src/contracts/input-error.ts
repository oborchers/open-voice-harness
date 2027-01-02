/** A known rejection of caller-supplied input, safe to return to the caller. */
export class InputError extends Error {}

/**
 * A rejection that names only fields and rules. It holds no content, so the diagnostics may
 * keep it.
 */
export class InvalidInput extends InputError {}
