const release = 'v0.14.0';
const installer = `https://github.com/oborchers/open-voice-harness/releases/download/${release}/ovh-installer.sh`;
const prefix = `/tmp/ovh-${release.slice(1)}`;

/** Tells the user how to bring a database this build no longer upgrades up to its baseline. */
export function outdatedSchema(version: number): string {
  return (
    `SQLite schema version ${version} is too old for this version of OVH to upgrade. The database was not changed. ` +
    `Start OVH ${release} once with the same options and from the same folder, stop it, then start this version again. ` +
    `This installs ${release} beside your installation and starts it: ` +
    `curl -LsSf ${installer} | sh -s -- --version ${release} --prefix ${prefix} && ${prefix}/bin/ovh`
  );
}
