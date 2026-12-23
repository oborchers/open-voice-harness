import type { ComponentProps } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { ArtifactRange } from '@ovh/core/contracts';
import { cn } from './cn';
import { markChanges } from './markdown-marks';

/** One tilde stays literal, because "~5 minutes" means about five minutes. */
const gfmOptions = { singleTilde: false };
export const markdownPlugins: NonNullable<ComponentProps<typeof ReactMarkdown>['remarkPlugins']> = [
  [remarkGfm, gfmOptions],
];

function SafeLink({ children, href, node: _node, ...props }: ComponentProps<'a'> & ExtraProps) {
  // Footnote anchors would open the app in a new tab, so only the number stays.
  if ('data-footnote-backref' in props) return null;
  if ('data-footnote-ref' in props) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
/** Agent output is external text. A remote image would disclose data by loading. */
function NoImage({ alt }: ComponentProps<'img'>) {
  return <span>{alt}</span>;
}
/** A wide table scrolls on its own, so it never widens the page. */
function ScrollTable({ node: _node, ...props }: ComponentProps<'table'> & ExtraProps) {
  return (
    <div role="region" aria-label="Table" tabIndex={0} className="markdown-table">
      <table {...props} />
    </div>
  );
}
export const markdownComponents = { a: SafeLink, img: NoImage, table: ScrollTable };

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}
function breakLines(node: MdastNode): void {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    breakLines(child);
    if (child.type !== 'text') return [child];
    return child
      .value!.split('\n')
      .flatMap((value, line) => [...(line ? [{ type: 'break' }] : []), { type: 'text', value }]);
  });
}
/** Senders write stored texts as plain lines, so a single line break stays one. */
function lineBreaks() {
  return (tree: MdastNode) => breakLines(tree);
}
const storedPlugins = [...markdownPlugins, lineBreaks];

/** Stored external text, formatted like an answer in the transcript, with its line breaks. */
export function Markdown({
  text,
  className,
  changed,
}: {
  text: string;
  className?: string;
  /** Parts of the source text whose blocks are marked. */
  changed?: ArtifactRange[] | undefined;
}) {
  return (
    <div className={cn('markdown', className)}>
      <ReactMarkdown
        remarkPlugins={changed ? [...storedPlugins, [markChanges, changed]] : storedPlugins}
        components={markdownComponents}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

const previewComponents = { img: ({ alt }: ComponentProps<'img'>) => alt || 'Image' };
/** The words of a Markdown text without its marks, for a row that opens the full text. */
export function MarkdownPreview({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={markdownPlugins}
      components={previewComponents}
      allowedElements={['img']}
      unwrapDisallowed
    >
      {text}
    </ReactMarkdown>
  );
}

const parser = unified().use(remarkParse).use(remarkGfm, gfmOptions);
/** Whether a preview of this text already shows everything the formatted text would. */
export function isPlainText(text: string): boolean {
  const [first, ...rest] = parser.parse(text).children;
  if (!first) return true;
  return (
    !rest.length &&
    first.type === 'paragraph' &&
    first.children.every((node) => node.type === 'text' && !node.value.includes('\n'))
  );
}
