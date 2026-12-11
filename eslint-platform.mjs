import { readFileSync } from 'node:fs';

const baseline = JSON.parse(
  readFileSync(new URL('./scripts/platform-allowlist.json', import.meta.url), 'utf8'),
);
export function validatePlatformBaseline(value) {
  if (value.startCount > 0)
    throw new Error('Platform allowlist must not grow above its zero baseline occurrences');
  if (value.startCount !== value.entries.reduce((sum, entry) => sum + entry.count, 0))
    throw new Error('Platform allowlist count drift');
  if (value.entries.length)
    throw new Error('Stale platform allowlist entries: the baseline is empty');
}
validatePlatformBaseline(baseline);

/** Match operating-system paths without treating HTTP routes as filesystem paths. */
export const platformRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { boundary: 'Platform-specific construct belongs in server/platform: {{key}}' },
  },
  create(context) {
    const seen = new Map();
    const osObjects = new Set(['os']);
    const osFunctions = new Set();
    const path = context.filename.replaceAll('\\', '/').split('/packages/').at(-1);
    function report(node, key) {
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      const allowed = baseline.entries.find(
        (entry) => entry.path === `packages/${path}` && entry.key === key,
      );
      if (!allowed || count > allowed.count)
        context.report({ node, messageId: 'boundary', data: { key } });
    }
    function literal(node, value) {
      if (typeof value !== 'string') return false;
      const osPath =
        /^(?:\/(?:bin|sbin|usr|etc|tmp|var|opt|home|Users|private|dev|proc|Library|System)(?:\/|$)|~\/|[A-Za-z]:[\\/]|\\\\)/;
      if (osPath.test(value) || value.includes('\\')) {
        report(node, `path:${value}`);
        return true;
      } else if (
        /^(?:sh|bash|zsh|dash|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i.test(
          value,
        ) ||
        /\/(?:sh|bash|zsh)$/.test(value)
      ) {
        report(node, `shell:${value}`);
        return true;
      }
      return false;
    }
    function member(node) {
      const property = node.computed ? node.property.value : node.property.name;
      const object = node.object.name;
      if (object === 'process' && property === 'platform') report(node, 'process.platform');
      if (osObjects.has(object) && property === 'platform') report(node, 'os.platform');
    }
    return {
      ImportDeclaration(node) {
        if (!['os', 'node:os'].includes(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'platform')
            osFunctions.add(specifier.local.name);
          else osObjects.add(specifier.local.name);
        }
      },
      MemberExpression: member,
      CallExpression(node) {
        if (osFunctions.has(node.callee.name)) report(node, 'os.platform');
      },
      Literal(node) {
        literal(node, node.value);
      },
      TemplateLiteral(node) {
        const parts = node.quasis.map((part) => part.value.cooked ?? part.value.raw);
        for (const value of [...parts, parts.join('')]) {
          if (literal(node, value)) break;
        }
      },
    };
  },
};
