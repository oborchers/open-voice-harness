import { useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const tickMs = 45;

/** Words with their trailing space, so that joining them restores the text. */
export function words(text: string): string[] {
  return text.match(/\s*\S+\s*/g) ?? [];
}

/**
 * Shows arriving speech word by word. A long backlog is caught up in larger
 * steps, so the text never trails the voice for long.
 */
export function useReveal(env: BrowserEnv, text: string, live: boolean): string {
  const animate = live && !env.matches(reducedMotionQuery);
  const all = words(text);
  const [shown, setShown] = useState(() => (animate ? 0 : all.length));
  const behind = animate && shown < all.length;
  useEffect(() => {
    if (!behind) return;
    return env.every(tickMs, () =>
      setShown((count) => count + Math.max(1, Math.ceil((all.length - count) / 12))),
    );
  }, [env, behind, all.length]);
  return behind ? all.slice(0, shown).join('') : text;
}

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}
const word = (value: string): Node => ({
  type: 'element',
  tagName: 'span',
  properties: { className: ['word'] },
  children: [{ type: 'text', value }],
});
function wrap(node: Node): void {
  if (!node.children || node.tagName === 'pre' || node.tagName === 'code') return;
  node.children = node.children.flatMap((child) => {
    if (child.type !== 'text') {
      wrap(child);
      return [child];
    }
    const parts = words(child.value ?? '');
    return parts.length ? parts.map(word) : [child];
  });
}
/** Markdown plugin: each word becomes its own element and fades in when it appears. */
export function fadeWords() {
  return (tree: Node) => wrap(tree);
}
