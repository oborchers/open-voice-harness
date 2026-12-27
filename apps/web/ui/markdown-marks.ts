import type { ArtifactRange } from '@ovh/core/contracts';

interface MarkedNode {
  type: string;
  children?: MarkedNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hProperties?: Record<string, string> };
}

/** The blocks that can show a change on their own. A tight list renders no paragraphs. */
const blocks = new Set(['paragraph', 'heading', 'code', 'listItem', 'tableRow']);

function touches({ position }: MarkedNode, ranges: ArtifactRange[]): boolean {
  const start = position?.start.offset ?? 0;
  const end = position?.end.offset ?? 0;
  return ranges.some((range) => range.start <= end && range.end >= start);
}

/** Marks the smallest block around each change and says whether it marked one. */
function mark(node: MarkedNode, ranges: ArtifactRange[]): boolean {
  if (node.type !== 'root' && !touches(node, ranges)) return false;
  const inside =
    node.type === 'listItem'
      ? (node.children ?? []).filter(({ type }) => type === 'list')
      : (node.children ?? []);
  const marked = inside.map((child) => mark(child, ranges)).includes(true);
  if (marked || !blocks.has(node.type)) return marked;
  node.data = { ...node.data, hProperties: { ...node.data?.hProperties, 'data-changed': '' } };
  return true;
}

/**
 * A deletion can leave its place between two blocks. Then the block that follows carries the
 * mark, at the end of the text the last one.
 */
function besides({ children }: MarkedNode, at: number): ArtifactRange | undefined {
  const next = children?.find(({ position }) => (position?.start.offset ?? 0) >= at);
  const block = next ?? children?.at(-1);
  if (!block?.position) return;
  const { start, end } = block.position;
  // Past the sign of a list or a quote, which stands before the words.
  const from = next ? (start.offset ?? 0) : (end.offset ?? 0) - 1;
  return { start: from, end: from + (next ? 4 : 1) };
}

/** A remark plugin that marks the blocks holding one of the changed parts of the source text. */
export function markChanges(ranges: ArtifactRange[]) {
  return (tree: MarkedNode) => {
    const [first] = ranges;
    if (mark(tree, ranges) || !first) return;
    const near = besides(tree, first.start);
    if (near) mark(tree, [near]);
  };
}
