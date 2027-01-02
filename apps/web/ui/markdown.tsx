import { useMemo, type ComponentProps } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { firstStepsBlock, localAttachmentId, type ArtifactRange } from '@ovh/core/contracts';
import { Picture } from './attachments';
import { cn } from './cn';
import { markChanges } from './markdown-marks';
import { DiagramOrCode } from './steps-view';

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
function LinkText({ children }: ComponentProps<'a'>) {
  return <>{children}</>;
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
/** The words of a node, as far as a cell needs to know how long it is. */
const words = (node: ExtraProps['node'] | { type: string; value?: string }): number => {
  if (!node) return 0;
  if ('children' in node)
    return node.children.reduce((sum, child) => sum + words(child as never), 0);
  return 'value' in node ? String(node.value).length : 0;
};
/** A short cell is marked, so that a place can keep "1.900 €" in one line. */
const cell = (Tag: 'td' | 'th') =>
  function Cell({ node, ...props }: ComponentProps<'td'> & ExtraProps) {
    return <Tag {...props} className={words(node) <= 12 ? 'cell-short' : undefined} />;
  };
export const markdownComponents = {
  a: SafeLink,
  img: NoImage,
  pre: DiagramOrCode,
  table: ScrollTable,
  td: cell('td'),
  th: cell('th'),
};

/** Shows an image of this conversation by its file ID. Any other address stays its description. */
function ownImage(conversation: string) {
  return function OwnImage({ src, alt }: ComponentProps<'img'>) {
    const reference = `/v1/conversations/${conversation}/attachments/${String(src)}`;
    if (!localAttachmentId(reference, conversation)) return <NoImage alt={alt} />;
    return <Picture key={reference} reference={reference} name={alt || 'Image'} wide />;
  };
}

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
  conversation,
  links = true,
}: {
  text: string;
  /** Off for the summary of a file, whose links are left to the download. */
  links?: boolean;
  className?: string;
  /** Parts of the source text whose blocks are marked. */
  changed?: ArtifactRange[] | undefined;
  /** The conversation whose files the text may show. Without it, no image loads. */
  conversation?: string;
}) {
  const components = useMemo(
    () => ({
      ...markdownComponents,
      ...(conversation && { img: ownImage(conversation) }),
      ...(!links && { a: LinkText }),
    }),
    [conversation, links],
  );
  return (
    <div className={cn('markdown', className)}>
      <ReactMarkdown
        remarkPlugins={changed ? [...storedPlugins, [markChanges, changed]] : storedPlugins}
        components={components}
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
/** Where the block that draws the diagram of this text starts. */
export function diagramStart(text: string): number | undefined {
  return firstStepsBlock(parser.parse(text))?.position?.start.offset;
}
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
