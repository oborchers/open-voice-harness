/** Code shows its text as written, so an image line inside it is no image. */
const code = /^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1|`[^`\n]*`/gm;
/** The address of an image, or of a reference definition, that names a stored file. */
const named = /(?:!\[(?:[^\]]|\](?!\())*\]\(|^ {0,3}\[[^\]\n]+\]:)\s*<?(upl_[^\s<>()"']*)/gm;

/** The file IDs that a Markdown text shows as images. */
export function imageFiles(text: string): string[] {
  return Array.from(text.replace(code, '').matchAll(named), (match) => match[1]!);
}
