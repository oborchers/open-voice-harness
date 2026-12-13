// One template for every server-rendered page. It loads nothing, runs no script and contains no
// app code. Colours, fonts and logo mirror apps/web. A test keeps styleHash in step with style.
const style = `
:root{color-scheme:light dark;--bg:#f5f6f5;--card:#fff;--ink:#1c2024;--muted:#5a626a;--line:#e2e6e4;--action:#2a6b4c;--hover:#235a40;--on:#fff;--logo:#2a6b4c;--logo-accent:#4fa77a;--warn:#8a4b00}
@media (prefers-color-scheme:dark){:root{--bg:#0f1214;--card:#1d2125;--ink:#e8ecef;--muted:#a1abb3;--line:#2b3136;--action:#3d7a5e;--hover:#32654e;--on:#f4faf7;--logo:#e8ecef;--logo-accent:#8cc3a8;--warn:#e5bd7d}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;padding:1.25rem;background:var(--bg);color:var(--ink);font:1rem/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{margin:auto;width:100%;max-width:24rem;padding:2.5rem 1.75rem;text-align:center;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:1rem}
main.wide{max-width:36rem}
svg{width:5rem;height:2.5rem;fill:none;stroke:var(--logo);stroke-width:38;stroke-linecap:round;stroke-linejoin:round}
svg .accent{stroke:var(--logo-accent)}
svg .wave{stroke-width:14}
h1{margin:1rem 0 0;font-size:1.5rem;line-height:1.3;letter-spacing:-.02em;text-wrap:balance}
p{margin:.5rem 0 0;font-size:.875rem;line-height:1.45;color:var(--muted);text-wrap:balance}
form{margin:0}
.action{display:flex;align-items:center;justify-content:center;width:100%;min-height:2.75rem;margin-top:1.75rem;padding:.5rem 1rem;border:0;border-radius:999px;background:var(--action);color:var(--on);font:500 .875rem/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;text-decoration:none;cursor:pointer}
.action:hover{background:var(--hover)}
.secondary{display:inline-flex;align-items:center;min-height:2.75rem;margin-top:.5rem;font-size:.875rem;color:var(--muted);text-underline-offset:.25em}
h2{margin:0;font-size:1rem;line-height:1.5;color:var(--ink)}
section{margin-top:1.5rem;padding-top:1.5rem;border-top:1px solid var(--line);text-align:left}
dl{margin:1.5rem 0 0;padding:.25rem 1rem 1rem;background:var(--bg);border-radius:.75rem;text-align:left}
dt{margin-top:.75rem;font-size:.75rem;color:var(--muted)}
dd{margin:0}
ul{margin:.5rem 0 0;padding-left:1.25rem;text-align:left;font-size:.875rem}
.warn{color:var(--warn);font-weight:600}
.lead{margin-top:1.25rem;text-wrap:wrap;text-align:left;color:var(--ink)}
label{display:block;margin-top:1rem;font-size:.875rem}
input[type=password]{width:100%;min-height:2.75rem;margin-top:.25rem;padding:.5rem .75rem;border:1px solid var(--muted);border-radius:.75rem;background:var(--card);color:var(--ink);font:inherit}
input:disabled{opacity:.5}
section .action{margin-top:.75rem}
.choices{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.75rem}
.choices .action{flex:1 1 10rem;width:auto;margin:0}
.action.outline{background:var(--card);color:var(--ink);border:1px solid var(--muted)}
.action.outline:hover{background:var(--bg)}
:focus-visible{outline:2px solid var(--logo-accent);outline-offset:2px}
`;
export const styleHash = 'sha256-xkk70ntAn7TR3kcLHgYtSBuH8tq//4Fe4b5MFqprFAE=';

const logo =
  '<svg viewBox="20 120 500 250" aria-hidden="true"><circle cx="108" cy="276" r="62"/><path class="accent" d="M300 214 232 276 300 338"/><path class="accent wave" d="M326 250Q338 276 326 302M352 232Q372 276 352 320"/><path d="M402 150V338M402 272C402 226 482 226 482 272V338"/></svg>';

export interface Page {
  title: string;
  heading: string;
  body: string;
  wide?: boolean;
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => entities[char]!);

// Without a script the server cannot know the browser's time zone, so times are UTC and say so.
const clock = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'UTC',
});
export function timeHtml(instant: number): string {
  return `<time datetime="${new Date(instant).toISOString()}">${clock.format(instant)} UTC</time>`;
}

export function htmlPage(
  page: Page,
  status = 200,
  headers: Record<string, string> = {},
  formTarget = '',
): Response {
  const form = formTarget ? `'self' ${formTarget}` : "'self'";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${page.title} · Open Voice Harness</title><style>${style}</style></head><body><main${page.wide ? ' class="wide"' : ''}>${logo}<h1>${page.heading}</h1>${page.body}</main></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; style-src '${styleHash}'; form-action ${form}; frame-ancestors 'none'; base-uri 'none'`,
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      },
    },
  );
}
