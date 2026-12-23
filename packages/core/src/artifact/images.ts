import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

interface MarkdownNode {
  type: string;
  url?: string;
  identifier?: string;
  children?: MarkdownNode[];
}

/** The parser of the display, so that exactly the images it would show are checked. */
const parser = unified().use(remarkParse).use(remarkGfm);

/** The file IDs that a Markdown text shows as images. */
export function imageFiles(text: string): string[] {
  const images: MarkdownNode[] = [];
  const addresses = new Map<string, string>();
  const visit = (node: MarkdownNode) => {
    if (node.type === 'image' || node.type === 'imageReference') images.push(node);
    // The first definition of a name counts.
    else if (node.type === 'definition' && !addresses.has(node.identifier!))
      addresses.set(node.identifier!, node.url!);
    node.children?.forEach(visit);
  };
  visit(parser.parse(text));
  // The parser reads a reference only when its definition exists.
  return images
    .map((image) => (image.url ?? addresses.get(image.identifier!))!)
    .filter((address) => address.startsWith('upl_'));
}
