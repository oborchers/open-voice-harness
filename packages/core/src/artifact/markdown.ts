import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

/** The parser of the display, so that exactly what it would show is read. */
export const markdown = unified().use(remarkParse).use(remarkGfm);
