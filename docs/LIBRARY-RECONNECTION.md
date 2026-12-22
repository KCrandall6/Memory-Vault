# Library identity and reconnection

Memory Vault stores a randomly generated UUID in a single-row `MemoryVaultIdentity` table in `memoryvault.db`. This binds the ID to the database and keeps it with a move or a whole-library copy. The app saves the expected ID and last known folder in its settings only after the archive and database validate and SQLite opens successfully for writing. Settings are replaced atomically. Windows drive letters are treated as locations.

Create makes a new `Memory Vault Library` folder under a selected parent using exclusive creation. Choose a different parent if that folder already exists. Memory Vault rejects creation inside a library, including through a Windows junction. Open verifies the archive, database layout, SQLite quick check, and any expected ID. It opens the database with creation disabled.

After startup, the app checks the ID from the database currently at the path and checks the filesystem identity of the root, archive, and database before using the active connection or copying files. The main process repeats the check around asynchronous library operations and rejects continuations from a previous session. The UI checks availability every two seconds while responsive. If a drive goes away or a different library takes its place, reconnect through the folder picker. The app keeps the expected ID and accepts a new location only when the database matches.

## Existing libraries

1. Keep a separate copy of the entire library before upgrading.
2. On first launch with path-only settings, select **Reconnect existing library** and choose the original library folder, or choose **Open an Existing Library** on a fresh profile. For older installs, the former app-data or executable-adjacent folder may be suggested. Confirm the real location before proceeding. The previous absolute path cannot identify the physical drive.
3. Memory Vault checks the existing database before opening it for write. A single SQLite transaction adds the ID and applies compatible schema initialization, including the existing legacy notes conversion. Original media and existing collection records are preserved. If initialization fails, the transaction rolls back and the prior settings remain in place.
4. Later launches verify the saved ID automatically. If you intentionally want to open an unrelated library or an older backup without that ID, use a separate test profile. A configured profile’s reconnect action always expects its saved library.

Libraries use SQLite rollback journals. If a library was externally converted to WAL mode, preserve the original and use a clean, verified rollback-journal copy. Memory Vault declines to probe WAL-mode databases to avoid creating SQLite sidecars before it verifies identity. If a new-library setup failed, choose a different destination or inspect the incomplete folder before handling it manually. The app will not automatically reuse the incomplete folder.

## Automated Windows verification

Run `npm ci` and `npm run build:installer` to prepare the native SQLite module for Electron, then run `npm test`. The suite uses Electron in Node mode and temporary libraries only. It simulates changed and reused drive roots, archive disappearance, and an import whose original session ends while the copy is pending. The suite also covers Windows-specific rooted paths and junctions.

## Manual Windows acceptance

Use a test VM or disposable Windows user profile, two spare USB drives, and sample media. Repeat on the Windows filesystems offered to beta testers. Keep a verified copy of the scratch library and record the test build, filesystem, original letter, database integrity, and sample-media hashes.

| Scenario | Steps and expected result |
| --- | --- |
| New library and restart | Create on USB, import an image and a video, add notes and tags, then close and reopen. Confirm search, previews, original-file export, and metadata edits. Try opening a folder containing only an archive, only a database, or a foreign SQLite database. Each fails without adding files. |
| USB absent at launch | Close the app, remove the expected drive, and reopen. The reconnect screen shows the last known path. No replacement library appears. Plug the original drive back in, reconnect, and verify the original records. |
| Changed letter | With the app closed, change the disposable USB drive’s letter in Windows Disk Management. Launch and reconnect using the new folder. Reopen again to verify that the new location persists. |
| Reused letter | Give the second drive the old letter and place its own valid, independently created scratch library at the same relative path. Both startup and reconnect must reject it. Compare its files and database before and after. |
| Loss while running | Remove the scratch drive while idle, and repeat during a deliberately large import or backup. Verify that later edits, imports, and copies stop. Reconnect the original library, run SQLite `PRAGMA integrity_check` on a copy, and check for any interrupted import or incomplete copy. |
| Packaging smoke | Run the above with a clean NSIS installation. Repeat create, reopen, and changed-letter reconnect from a signed experimental AppX when its branch contains the library changes. Verify that each package uses its own intended settings and that the updater remains appropriate for the channel. |

## Remaining limits

- Drive checks occur immediately before filesystem and database operations. Windows or the device can still fail after the check during an in-flight OS write. SQLite recovery and the filesystem determine the final results. An interrupted import can leave a partial or unindexed file, and an interrupted backup can leave an incomplete destination. Verified backup/restore and atomic import are separate work.
- Byte-for-byte copies and backups retain their source UUID and represent the same logical library. Reconnect cannot distinguish a cloned copy from its source across sessions. Avoid treating those copies as independently writable libraries, and avoid concurrent access from two app processes.
- Existing absolute media paths still use their old drive mappings. The library can reconnect while those individual legacy files need to be located separately.
- Unreadable or malformed app settings fail closed. Recover the settings from a known-good copy or use a separate profile to explicitly open the known-good library.
