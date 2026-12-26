import { baselineInstallerUrl } from './release-settings';

const release = 'v0.14.0';
const prefix = `/tmp/ovh-${release.slice(1)}`;

/** Tells the user how to bring a database this build no longer upgrades up to its baseline. */
export function outdatedSchema(version: number): string {
  // Each command stands on its own line, so that a copy of it carries no punctuation.
  return [
    `SQLite schema version ${version} is too old for this version of OVH to upgrade. The database was not changed.`,
    `Start OVH ${release} once, stop it, then start this version again. Install it beside your installation:`,
    `  curl -LsSf ${baselineInstallerUrl} | sh -s -- --version ${release} --prefix ${prefix}`,
    'Then run it from the same folder, with the options you start OVH with, such as --home or --profile:',
    `  ${prefix}/bin/ovh`,
  ].join('\n');
}
