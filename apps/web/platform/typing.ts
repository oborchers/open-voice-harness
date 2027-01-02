/** Whether the user is in the middle of writing. Then nothing moves by itself. */
export function typing(page: Document = document): boolean {
  const element = page.activeElement;
  const field = element?.tagName === 'TEXTAREA' || element?.tagName === 'INPUT';
  return field && (element as HTMLTextAreaElement).value.trim() !== '';
}
