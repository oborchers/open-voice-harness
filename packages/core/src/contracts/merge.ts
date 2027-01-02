/** Replaces lines [start, end) of the base with `lines`. An insertion has start equal to end. */
interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

/** How many lines of `a` from i and `b` from j stay in both, for every i and j. */
function common(a: readonly string[], b: readonly string[]): Uint32Array {
  const width = b.length + 1;
  const length = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      length[i * width + j] =
        a[i] === b[j]
          ? length[(i + 1) * width + j + 1]! + 1
          : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
  return length;
}

/** The runs of lines that differ, walked along the lines that both keep. */
function walk(a: readonly string[], b: readonly string[]): Hunk[] {
  const length = common(a, b);
  const width = b.length + 1;
  const found: Hunk[] = [];
  let open: Hunk | undefined;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = undefined;
      i++;
      j++;
      continue;
    }
    if (!open) found.push((open = { start: i, end: i, lines: [] }));
    const drop = j === b.length || length[(i + 1) * width + j]! >= length[i * width + j + 1]!;
    if (i < a.length && drop) open.end = ++i;
    else open.lines.push(b[j++]!);
  }
  return found;
}

function changes(base: readonly string[], next: readonly string[]): Hunk[] {
  const most = Math.min(base.length, next.length);
  let head = 0;
  while (head < most && base[head] === next[head]) head++;
  let tail = 0;
  while (tail < most - head && base.at(-1 - tail) === next.at(-1 - tail)) tail++;
  const between = (lines: readonly string[]) => lines.slice(head, lines.length - tail);
  return walk(between(base), between(next)).map(({ start, end, lines }) => ({
    start: start + head,
    end: end + head,
    lines,
  }));
}

const inserts = ({ start, end }: Hunk) => start === end;

/** Whether two changes touch the same lines of the base. */
function clash(one: Hunk, other: Hunk): boolean {
  if (inserts(one) && inserts(other)) return false;
  if (inserts(one)) return one.start > other.start && one.start < other.end;
  if (inserts(other)) return other.start > one.start && other.start < one.end;
  return one.start < other.end && other.start < one.end;
}

/** Whether mine hold their change already, also when the writer went on typing after it. */
function has(own: Hunk, their: Hunk): boolean {
  if (own.start !== their.start || own.end !== their.end) return false;
  const [mine, theirs] = [own.lines.join('\n'), their.lines.join('\n')];
  return inserts(own) ? mine.startsWith(theirs) : mine === theirs;
}

/** Their changes that leave mine alone, and all of mine, in the order of the base. */
function combined(mine: Hunk[], theirs: Hunk[]): Hunk[] {
  const added = theirs.filter((their) => !mine.some((own) => clash(own, their) || has(own, their)));
  // At one place an insertion comes before a replacement, theirs before mine.
  return [...added, ...mine].sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Brings what someone else made of `base` into `mine`, line by line. Where both changed the same
 * lines mine count, so that no word of the writer is lost.
 */
export function mergeTexts(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine;
  if (mine === base) return theirs;
  const lines = base.split('\n');
  const merged: string[] = [];
  let kept = 0;
  for (const hunk of combined(
    changes(lines, mine.split('\n')),
    changes(lines, theirs.split('\n')),
  )) {
    merged.push(...lines.slice(kept, hunk.start), ...hunk.lines);
    kept = Math.max(kept, hunk.end);
  }
  return [...merged, ...lines.slice(kept)].join('\n');
}
