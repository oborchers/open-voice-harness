// TRANSITION CODE for the update from v0.14.0, see previous-release-text.ts.
import { parse } from 'smol-toml';

export interface TomlLine {
  /** The line as it stands, with its line end. */
  text: string;
  /** The table it belongs to. A header belongs to the table it opens. */
  table: string[];
  /** The key that a line sets, unless it continues a value or is dotted. */
  key?: string | undefined;
  /** The line opens a table. */
  header?: boolean;
  /** The comment behind the value or the header, with the space before it. */
  comment: string;
}

interface Scan {
  /** The quotes of the multiline string that is open. */
  quote: string;
  /** Open brackets of a value that goes on in the next line. */
  depth: number;
}

/** Strings and comments of TOML, or one bracket. An unclosed multiline string keeps its quotes. */
const token = /("""|''')|"(?:\\.|[^"\\])*"|'[^']*'|([[{])|([\]}])|([ \t]*#[^\r\n]*)/g;

/** Follows strings and brackets through one line and returns its comment. */
function follow(text: string, scan: Scan): string {
  let start = 0;
  if (scan.quote) {
    const end = text.indexOf(scan.quote);
    if (end < 0) return '';
    start = end + 3;
    scan.quote = '';
  }
  const rest = text.slice(start);
  token.lastIndex = 0;
  for (let match = token.exec(rest); match; match = token.exec(rest)) {
    const [, quote, open, close, comment] = match;
    if (comment !== undefined) return comment;
    if (open) scan.depth++;
    if (close) scan.depth--;
    if (!quote) continue;
    const end = rest.indexOf(quote, match.index + 3);
    if (end < 0) {
      scan.quote = quote;
      return '';
    }
    token.lastIndex = end + 3;
  }
  return '';
}

/** The keys of a table header, read by the parser so that quoted keys count. */
function headerPath(header: string): string[] {
  let node: unknown = parse(header);
  const path: string[] = [];
  while (node && typeof node === 'object' && !Array.isArray(node)) {
    const [entry] = Object.entries(node);
    if (!entry) break;
    path.push(entry[0]);
    node = entry[1];
  }
  return path;
}

const assignment = /^[ \t]*(?:([A-Za-z0-9_-]+)|"([^"\\]*)"|'([^']*)')[ \t]*=/;

/** Each line of a TOML text that the parser accepts, with the table and key it sets. */
export function tomlLines(source: string): TomlLine[] {
  const scan: Scan = { quote: '', depth: 0 };
  let table: string[] = [];
  return source.split(/(?<=\n)/).map((text) => {
    const plain = !scan.quote && scan.depth === 0;
    const header = plain && /^[ \t]*\[/.test(text);
    const comment = follow(text, scan);
    if (header) {
      // An array of tables is none that OVH changes.
      table = /^[ \t]*\[\[/.test(text) ? ['[[]]'] : headerPath(text);
      return { text, table, comment, header };
    }
    const match = plain ? assignment.exec(text) : null;
    const key = match?.[1] ?? match?.[2] ?? match?.[3];
    return { text, table, key, comment };
  });
}
