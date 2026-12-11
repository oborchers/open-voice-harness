export function browserCommand(url: string, platform = process.platform): string[] {
  if (platform === 'darwin') return ['open', url];
  if (platform === 'win32') return ['rundll32.exe', 'url.dll,FileProtocolHandler', url];
  return ['xdg-open', url];
}
export async function openBrowser(url: string): Promise<void> {
  try {
    const child = Bun.spawn(browserCommand(url), {
      env: process.env,
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
    const exit = await child.exited.finally(() => clearTimeout(timer));
    if (exit !== 0) throw new Error('browser launcher failed');
  } catch {
    console.error(`Could not open browser. Open ${url} manually.`);
  }
}
