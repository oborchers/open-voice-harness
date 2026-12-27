/** The sender's name for a subject, on its own small line above what it names. */
export function Topic({ topic }: { topic: string }) {
  return (
    <span data-topic className="block text-xs font-semibold wrap-anywhere">
      {topic}
    </span>
  );
}
