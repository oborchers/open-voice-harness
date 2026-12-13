import type { BrowserEffectiveConfig, EffectiveSetting } from '@ovh/core/contracts';
import type { Api } from '../../platform/api';
import { ConfigurationSection } from '../effective-configuration';
import { agentLabel } from '../unlock-agents';
import { toolLabel } from '../unlock-tools';
import { Loaded } from './loaded';

type Page = 'tools' | 'agents';
type Capabilities = NonNullable<BrowserEffectiveConfig['capabilities']>;

function EditHint({ profileFile }: Pick<Capabilities, 'profileFile'>) {
  return (
    <p className="rounded-lg border border-line bg-raise p-3 text-sm [overflow-wrap:anywhere]">
      <strong>Read only.</strong>{' '}
      {profileFile ? (
        <>
          To make changes, edit <code>{profileFile}</code> on the server and restart OVH. If a
          setting comes from <code>unlock.toml</code> or a project profile, edit that file in the
          corresponding profile folder.
        </>
      ) : (
        'To make changes, open OVH at its local address on the computer that runs it.'
      )}
    </p>
  );
}

function labelRows(rows: EffectiveSetting[], label: (name: string) => string) {
  return rows.map((row) => ({ ...row, label: label(row.label) }));
}

export function ReadOnlyCapabilities({
  api,
  page,
  signIn,
}: {
  api: Api;
  page: Page;
  signIn: string;
}) {
  return (
    <Loaded load={() => api.effectiveConfig()} signIn={signIn}>
      {({ capabilities }) =>
        !capabilities ? (
          <p role="status" className="text-sm text-muted">
            This server does not report its active tool and agent settings.
          </p>
        ) : (
          <section aria-label="Read-only capability settings" className="space-y-5">
            <EditHint {...capabilities} />
            {page === 'tools' ? (
              <ConfigurationSection
                title="Tools on this computer"
                settings={labelRows(capabilities.tools, toolLabel)}
              />
            ) : (
              <>
                <ConfigurationSection
                  title="Coding agents"
                  settings={labelRows(capabilities.agents, agentLabel)}
                />
                {capabilities.handWork.length > 0 && (
                  <ConfigurationSection
                    title="Can receive work from connected agents"
                    settings={labelRows(capabilities.handWork, agentLabel)}
                  />
                )}
              </>
            )}
          </section>
        )
      }
    </Loaded>
  );
}
