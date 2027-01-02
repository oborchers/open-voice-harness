/** Whether the user is in the middle of writing. Then nothing moves by itself. */
export function typing(page: Document = document): boolean {
  const element = page.activeElement;
  const field = element?.tagName === 'TEXTAREA' || element?.tagName === 'INPUT';
  // The writing window counts also while it is still empty: the caret is there to write.
  if (element?.hasAttribute('data-writer')) return true;
  return field && (element as HTMLTextAreaElement).value.trim() !== '';
}
