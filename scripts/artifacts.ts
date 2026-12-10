export async function artifact(path: string, value: string, check: boolean): Promise<void> {
  if (check) {
    if (!(await Bun.file(path).exists()) || (await Bun.file(path).text()) !== value)
      throw new Error(`Generated artifact differs: ${path}. Run bun run generate.`);
  } else await Bun.write(path, value);
}
