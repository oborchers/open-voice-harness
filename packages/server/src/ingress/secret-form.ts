export interface SecretView {
  reference: string;
  name: string;
  store: string;
  set: boolean;
  time: string;
}
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
export function secretForm(entries: SecretView[]): string {
  const forms = entries
    .map((entry, index) => {
      const id = `secret-${index}`;
      return `<section><h2>${escape(entry.name)}</h2>
<p>Store: ${escape(entry.store)}</p>
<p role="status">${entry.set ? 'Set' : 'Not set'}. Checked <time datetime="${escape(entry.time)}">${escape(entry.time)}</time>.</p>
<form method="post" action="/settings/secrets">
<input type="hidden" name="reference" value="${escape(entry.reference)}">
<label for="${id}">New value for ${escape(entry.name)}</label>
<input id="${id}" name="value" type="password" required maxlength="4096" autocomplete="new-password" spellcheck="false" autocapitalize="off" ${entry.store === 'env' ? 'disabled' : ''}>
${entry.store === 'env' ? '<p>Read-only environment reference. Update it in its owning store.</p>' : '<button type="submit">Save key</button>'}
</form></section>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Keys | Open Voice Harness</title>
<style>body{font:1.1rem system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1.5rem}section{margin:2.5rem 0}h2,p,time{overflow-wrap:anywhere}label{display:block;margin:1rem 0 .4rem}input[type=password]{box-sizing:border-box;width:100%;font:inherit;padding:.7rem}button{font:inherit;margin:.7rem 0;padding:.7rem 1rem}a{ text-underline-offset:.2em }input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid #185abc;outline-offset:3px}@media(max-width:480px){body{margin:2rem auto}}</style></head>
<body><main><a href="/">Conversation</a><h1>Keys</h1><p>Save keys for references in your profile. Saved values are never displayed.</p>${forms || '<p>No key references in this profile.</p>'}</main></body></html>`;
}
