function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

function normalized(value: string): string {
  return ` ${value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

/** Give each candidate the shortest distinctive suffix of its parent path. */
export function folderLabels(paths: readonly string[]): string[] {
  const parents = paths.map((path) => pathSegments(path).slice(0, -1));
  return parents.map((parent, index) => {
    for (let count = 1; count <= parent.length; count++) {
      const suffix = parent.slice(-count).join('/');
      const shared = parents.some(
        (other, position) =>
          position !== index &&
          other.slice(-count).join('/').toLowerCase() === suffix.toLowerCase(),
      );
      if (!shared) return suffix;
    }
    return paths[index]!;
  });
}

export function folderChoiceMatches(reply: string, paths: readonly string[]): boolean {
  const exact = paths.filter((path) => reply.toLowerCase().includes(path.toLowerCase()));
  if (exact.length) return exact.length === 1;
  const words = normalized(reply);
  const segments = paths.map((path) => pathSegments(path).map(normalized));
  const labels = folderLabels(paths).map(normalized);
  return (
    segments.filter((candidate, index) => {
      const others = segments.filter((_, position) => position !== index).flat();
      return [...candidate, labels[index]!].some(
        (part) => part.trim() && !others.includes(part) && words.includes(part),
      );
    }).length === 1
  );
}
