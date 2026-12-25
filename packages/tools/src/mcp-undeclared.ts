import { serverAboutChars, serverAboutServers } from './context-limits';
import type { McpClient } from './mcp-client';
import type { McpToolsPort } from './mcp-tools-port';

/** Names what an offer leaves out, so that a model knows there is more to look for. */
export class McpUndeclared {
  /** Marked server descriptions, so that an unchanged one is quoted with the same bytes. */
  private readonly quoted = new Map<string, string>();
  constructor(private readonly port: McpToolsPort) {}
  /** The servers with tools that the profile allows and the offer does not declare. */
  hidden(offered: ReadonlySet<string>): { server: McpClient; count: number }[] {
    const { registry, servers, routes } = this.port;
    if (!registry) return [];
    return [...servers.values()].flatMap((server) => {
      const count = [...routes].filter(
        ([name, route]) =>
          route.server === server && !offered.has(name) && registry.permits(name, true),
      ).length;
      return count ? [{ server, count }] : [];
    });
  }
  note(offered: ReadonlySet<string>): string | undefined {
    const hidden = this.hidden(offered);
    if (!hidden.length) return;
    const list = hidden.map(({ server, count }) => `${server.source.name} (${count})`).join(', ');
    const about = hidden.flatMap(({ server }) => this.quote(server)).slice(0, serverAboutServers);
    return [
      `More tools are not declared: ${list}. Search these servers here before you say that something cannot be found or done.`,
      ...about,
    ].join('\n');
  }
  private quote(server: McpClient): string[] {
    const { about } = server;
    if (!about) return [];
    const { name } = server.source;
    const text = Array.from(about.replace(/\s+/g, ' ').trim()).slice(0, serverAboutChars).join('');
    const key = JSON.stringify([name, text]);
    const marked =
      this.quoted.get(key) ?? this.port.registry!.externalDescription(`mcp:${name}`, text);
    this.quoted.set(key, marked);
    return [`${name} describes itself: ${marked}`];
  }
}
