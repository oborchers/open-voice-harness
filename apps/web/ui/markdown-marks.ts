import type { ArtifactRange } from '@ovh/core/contracts';

interface MarkedNode {
  type: string;
  children?: MarkedNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hProperties?: Record<string, string> };
}

/** The blocks that can show a change on their own. A tight list renders no paragraphs. */
const blocks = new Set(['paragraph', 'heading', 'code', 'listItem', 'tableRow']);

function touches({ position }: MarkedNode, range: ArtifactRange): boolean {
  const start = position?.start.offset ?? 0;
  const end = position?.end.offset ?? 0;
  return range.start <= end && range.end >= start;
}

/** A list item holds further blocks only in a nested list. Its own words are the item's. */
function inner({ type, children = [] }: MarkedNode): MarkedNode[] {
  return type === 'listItem' ? children.filter((child) => child.type === 'list') : children;
}

function carry(node: MarkedNode): void {
  node.data = { ...node.data, hProperties: { ...node.data?.hProperties, 'data-changed': '' } };
}

/** Marks the smallest block around a change and says whether it marked one. */
function mark(node: MarkedNode, range: ArtifactRange): boolean {
  if (node.type !== 'root' && !touches(node, range)) return false;
  const marked = inner(node)
    .map((child) => mark(child, range))
    .includes(true);
  if (marked || !blocks.has(node.type)) return marked;
  carry(node);
  return true;
}

/** Every block that can carry a mark, in the order of the text. */
function listed(node: MarkedNode): MarkedNode[] {
  return [...(blocks.has(node.type) ? [node] : []), ...inner(node).flatMap(listed)];
}

/**
 * A remark plugin that marks the blocks holding one of the changed parts of the source text.
 * A deletion can leave its place between two blocks. Then the block that follows carries the
 * mark, at the end of the text the last one.
 */
export function markChanges(ranges: ArtifactRange[]) {
  return (tree: MarkedNode) => {
    for (const range of ranges) {
      if (mark(tree, range)) continue;
      const all = listed(tree);
      const after = all.find(({ position }) => (position?.start.offset ?? 0) >= range.start);
      const near = after ?? all.at(-1);
      if (near) carry(near);
    }
  };
}
