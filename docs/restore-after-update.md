# Restore old data after an update

An update replaces the program. It does not replace your data. OVH keeps
conversations, settings and attachments in the OVH home (`~/.ovh` unless you
chose another with `--home`). Most updates need nothing from you. Read this
page when a new version misbehaves and you want your previous state back.

## What lives where

Three kinds of data are stored separately. A database backup covers only the
first.

| Data | Location in the OVH home | Saved by the upgrade backup |
| --- | --- | --- |
| Conversations, transcripts, tasks, tokens, inbox | `state/runtime.sqlite` (or the file named by `state_path`) | Yes |
| Attachment files | `state/attachments/<conversation>/<upload>` | No. The database keeps only references |
| Settings, profiles and credentials | `config.toml`, `profiles/`, `state/settings/`, `state/workspaces/`, `state/preferences/`, `state/cost-warnings.toml` and your key store | No |

An update never moves or deletes the files in the last two rows. Only the
database changes its format. Include the whole OVH home in your own backups.

## The automatic database backup

When a new version must upgrade an older database, OVH first saves a copy in
`<database filename>.backups` next to the database, for example
`state/runtime.sqlite.backups/schema-4-<time>-<id>.sqlite`. The number after
`schema-` is the version the database had before the upgrade. A fresh or
current database needs no copy. If OVH cannot save the copy, it stops before
it migrates. OVH never deletes these files, so remove old ones yourself.
Ignore hidden `.partial-*` folders. See
[Backups before upgrades](runtime-contract.md#backups-before-upgrades).

## Go back to the previous version

1. Stop OVH and every command that uses its database.
2. Install the previous release. A newer database is rejected by an older
   version, so the old program cannot open the upgraded file.
3. Pick the backup whose `schema-<n>` matches the version you want to run.
   The changelog names the schema versions an upgrade crosses.
4. Copy that backup file by itself to an unused path. Do not edit the backup.
5. Set `state_path` in your OVH configuration to the copy and start the old
   version. The upgraded database and the original backup stay untouched.
6. Run `ovh doctor` to check that the database matches the version.

What you lose: everything written after the backup was taken, such as new
messages, tasks and tokens. Attachment files uploaded later stay on disk
without a conversation reference. Work that an agent did outside OVH stays
done. Check its status in the agent's own system before you retry it.

## Keep the new version and recover old data

To stay on the new version but bring back older conversations, keep the new
database and open the backup read-only with the SQLite tools of your choice.
OVH has no command that merges two databases.

## Settings and the previous start

`ovh migrate restore` returns a working folder to its previous start
configuration. It changes settings only and never touches the database. See
[Settings migration](runtime-contract.md#settings-migration).

## Start with empty state

Keep the current database and set `state_path` to an unused path. Conversations
stay in the original file and can be reopened later by setting `state_path`
back.

## Related

- [Updating a standalone installation](distribution.md#updates)
- [Updating a service](local-service.md#update-and-restart)
- [SQLite schema version](runtime-contract.md#sqlite-schema-version)
