# Restore old data after an update

An update replaces the program. It does not replace your data. OVH keeps
conversations, settings and uploaded files outside the program. Most updates
need nothing from you. Read this page when a new version misbehaves and you
want your previous state back.

## What lives where

Three kinds of data are stored separately. The automatic backup covers only
the first. Paths below are the defaults under the OVH home (`~/.ovh` unless
you chose another with `--home`). A `state_path` setting, a trusted
project's `.ovh/` folder and an external key store can place data elsewhere.

| Data                                                                              | Default location                                                                                                                                                                                       | Saved by the upgrade backup            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Conversations, transcripts, tasks, tokens, inbox, files embedded in agent results | `state/runtime.sqlite` (or the file named by `state_path`)                                                                                                                                             | Yes                                    |
| Uploaded attachment files                                                         | `state/attachments/<ses_ID>/<upl_ID>`, each with a `.json` file beside it                                                                                                                              | No. The database keeps only references |
| Settings, profiles and credentials                                                | `config.toml`, `profiles/`, `state/settings/`, `state/workspaces/`, `state/preferences/`, `state/cost-warnings.toml`, `state/update-check.toml`, a trusted project's `.ovh/` folder and your key store | No                                     |

An update never moves or deletes the files in the last two rows. Only the
database changes its format. Include these files in your own backups.

## The automatic database backup

The first time a newer version upgrades an older database, OVH saves a copy in
`<database filename>.backups` next to the database, for example
`state/runtime.sqlite.backups/schema-21-<time>-<id>.sqlite`. A server start or
a token command can be that first access. The number after `schema-` is the
version the database had before the upgrade. A fresh or current database needs
no copy. If OVH cannot save the copy, it stops before it migrates. OVH keeps
every backup, so remove old ones yourself. Ignore hidden `.partial-*` folders.
See [Backups before upgrades](runtime-contract.md#backups-before-upgrades).

## Go back to the previous version

1. Stop OVH and every command that uses its database. A service that restarts
   itself needs to be unloaded, for example `launchctl bootout` on macOS or
   `systemctl stop` on Linux, not only sent a signal.
2. Install the previous release. An older version rejects a newer database, so
   it cannot open the upgraded file.
3. Pick the backup whose `schema-<n>` matches the version you want to run.
   The migration register of that release tag
   (`packages/core/src/migrations/index.ts`) shows its schema version. The
   error of an older program that meets a newer database also names both
   versions.
4. Copy that backup file by itself to an unused path. Do not edit the backup.
5. Set `state_path` in your OVH configuration to the copy. Start the old
   version with the same working folder, home and profile as before. The
   upgraded database and the original backup stay untouched.
6. Run `ovh doctor` with the same options to check that the old version
   accepts the database.

What you lose: everything written after the backup was taken, such as new
messages, tasks and tokens. Attachment files uploaded later stay on disk
without a conversation reference. Work that an agent did outside OVH stays
done. Check its status in the agent's own system before you retry it.

## Look at old data without changing the current database

To stay on the new version and only read older conversations, open a copy of
the backup with the SQLite tools of your choice. OVH has no command that
merges two databases. To use the backup inside OVH, copy it, set `state_path`
to the copy and start the new version. It upgrades the copy again and saves
another backup first. This replaces the active conversations with the old ones.
A copy below schema 21 is rejected. Start v0.14.0 with it once first, as the
[schema version rules](runtime-contract.md#sqlite-schema-version) describe.

## Settings and the previous start

`ovh migrate restore` archives the imported settings file of the current
working folder in the same home. At the next start OVH uses the profile and
options you give it, as before the import. It never touches the database or
other settings files. See
[Settings migration](runtime-contract.md#settings-migration).

## Start with empty state

Keep the current database and set `state_path` to an unused path. Conversations
stay in the original file and can be reopened later by setting `state_path`
back.

## Related

- [Updating a standalone installation](distribution.md#updates)
- [Updating a service](local-service.md#update-and-restart)
- [SQLite schema version](runtime-contract.md#sqlite-schema-version)
