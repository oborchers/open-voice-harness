import { escapeHtml, timeHtml, type Page } from './html-page';

export interface SecretView {
  reference: string;
  name: string;
  store: string;
  set: boolean;
  time: number;
}
export function secretForm(entries: SecretView[]): Page {
  const forms = entries
    .map((entry, index) => {
      const id = `secret-${index}`;
      return `<section><h2>${escapeHtml(entry.name)}</h2>
<p>Store: ${escapeHtml(entry.store)}</p>
<p role="status">${entry.set ? 'Set' : 'Not set'}. Checked ${timeHtml(entry.time)}.</p>
<form method="post" action="/settings/secrets">
<input type="hidden" name="reference" value="${escapeHtml(entry.reference)}">
<label for="${id}">New value for ${escapeHtml(entry.name)}</label>
<input id="${id}" name="value" type="password" required maxlength="4096" autocomplete="new-password" spellcheck="false" autocapitalize="off" ${entry.store === 'env' ? 'disabled' : ''}>
${entry.store === 'env' ? '<p>Read-only environment reference. Update it in its owning store.</p>' : '<button class="action" type="submit">Save key</button>'}
</form></section>`;
    })
    .join('');
  return {
    title: 'Keys',
    heading: 'Keys',
    wide: true,
    body: `<p>Save keys for references in your profile. Saved values are never displayed.</p>${forms || '<p>No key references in this profile.</p>'}<a class="secondary" href="/">Conversation</a>`,
  };
}
