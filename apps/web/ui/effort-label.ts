export function effortLabel(effort: string) {
  if (effort === 'xhigh') return 'Extra high';
  if (effort === 'max') return 'Maximum';
  return effort[0]!.toUpperCase() + effort.slice(1);
}
