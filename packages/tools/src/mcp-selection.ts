import { declaredToolBytes } from './context-limits';

export interface Declaration {
  name: string;
  bytes: number;
}
export interface DeclarableCatalog {
  /** Every page of the server's catalog is known. */
  complete: boolean;
  tools: Declaration[];
}

/**
 * Which connected tools the model is offered directly. Tools that were looked up come first, newest
 * first. Then whole catalogs in configured order, each only if all of it fits. The result does not
 * depend on which server answered first. Everything else stays reachable through mcp_call.
 */
export function selectDeclarations(
  found: readonly string[],
  catalogs: readonly DeclarableCatalog[],
  room: number,
): Set<string> {
  const sizes = new Map(catalogs.flatMap(({ tools }) => tools.map((t) => [t.name, t.bytes])));
  const chosen = new Set<string>();
  let total = 0;
  const add = (names: string[]) => {
    const bytes = names.reduce((sum, name) => sum + sizes.get(name)!, 0);
    if (chosen.size + names.length > room || total + bytes > declaredToolBytes) return;
    for (const name of names) chosen.add(name);
    total += bytes;
  };
  for (const name of found) if (sizes.has(name) && !chosen.has(name)) add([name]);
  for (const { complete, tools } of catalogs)
    if (complete) add(tools.map(({ name }) => name).filter((name) => !chosen.has(name)));
  return chosen;
}
