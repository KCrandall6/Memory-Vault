# Backup and restore

Use **Vault Settings → Backup, Restore & Copy → Create Backup**. Choose a folder outside the library, preferably on a separate drive. The progress message shows when Memory Vault snapshots SQLite, copies media, and verifies the output. Keep the entire resulting folder together.

**Restore from Backup** is available in Vault Settings and on the setup/reconnect screen. Select the completed backup folder and an existing destination parent outside the backup and any library. Memory Vault verifies the backup, creates a separate `MemoryVault-Restored-…` folder, then opens the new library. The selected library changes only after the restored database opens successfully. Preserve the original and the backup as separate folders. Memory Vault saves one active library per app profile.

## Consistency and verification

- Memory Vault holds an exclusive operation slot for the entire transfer, including the dialogs. Import, edits, deletes, library switching, and exports are blocked while it is held. If one of those actions is already running, let it finish and retry the copy.
- An independent SQLite read connection makes an online backup using `better-sqlite3`’s backup API. The app copies the full regular-file archive, including unindexed files and empty folders. Valid legacy absolute references inside the archive become portable paths in the snapshot. Missing media or references outside the archive stop the copy.
- Each copy starts in a clearly named `.memory-vault-incomplete-…` folder with an incomplete marker. A successful copy passes SQLite integrity and foreign-key checks, archive structure and referenced-file checks. Its manifest records file lengths and SHA-256 hashes. Memory Vault publishes the verified folder by renaming it under the same parent. It uses a unique final name and exclusive output-file creation. Incomplete folders may be retained for inspection and are rejected by Open and Restore.
- Restore checks the source against the manifest, then checks the new copy against the same manifest before changing its ID. It reruns database and media-reference checks after assigning the new ID. The manifest detects accidental damage or partial copies. It is unsigned and assumes a backup from a trusted source.
- Destination validation checks the selected path for links and junctions, then checks the resolved path for backup folders and locations inside existing libraries. The copy checks known source and destination directories and the active session between filesystem operations. Archive links and unsupported entries are rejected.

## Library identities

| Folder | ID and opening behavior |
| --- | --- |
| Verified backup | Retains the source ID in its database and manifest. Open and Reconnect refuse it. Use Restore from Backup so the snapshot remains available. |
| Restored library | Gets a fresh UUID, so it cannot impersonate the expected original after a drive-letter change. The app opens this new library explicitly after verification. |
| Shareable copy | Gets a fresh UUID and verified portable content. Use Open an Existing Library from a separate profile. It includes private metadata and notes. The manifest excludes the source machine's absolute path. |
| Older backup | An older raw-copy backup has no verified inventory. Keep it intact. This restore workflow requires the current verified format and cannot establish the original consistency of older copies. |

## Windows acceptance checklist

Work in a disposable Windows profile using synthetic files. Test the unsigned NSIS installer on a clean VM and repeat the key cases on a signed AppX build when this branch is integrated with the Store experiment.

1. Create a disposable library, preferably on spare USB. Import an image and a video, add a collection, people, tags, and a note, then create a backup on a different volume. Check all progress stages and verify that the completed folder contains `backup-info.json`, the database, and archive.
2. Try selecting the live library folder, an archive subfolder, and a junction to either. Each should be rejected before creating an output. Create two backups to the same valid parent and confirm that both remain intact.
3. Restore one verified backup under a new parent. Confirm that Vault Settings shows the restored path and that search, previews, metadata, and exports work after restarting. Edit a restored record and check that neither the original nor the backup changes.
4. Corrupt or delete a file in a disposable backup copy and attempt to restore it. The app should reject it and keep the current library selected. Try opening a completed backup directly and confirm that the app points to Restore from Backup.
5. Simulate interruption by ending the test app while a large scratch archive is being copied. Retain the resulting staging folder and confirm that both Open and Restore reject it. Repeat with a disposable virtual disk or a safely ejected spare drive. If Windows reports the device is in use, leave it connected. Verify that no final folder appears on failure.
6. With the original absent, restore a known-good backup from the reconnect screen. Verify that the restored library opens with a new ID and survives restart. Record Windows build, filesystem, app package, and test outcomes.

## Limits

- The write gate coordinates one Memory Vault process. Keep other Memory Vault instances and external editors closed. The app detects many outside database or file changes but cannot lock external filesystem clients. There is no atomic snapshot across the entire volume.
- Device failure can occur during an OS write. A verified output and atomic directory rename reduce partial-copy errors. They cannot guarantee physical durability through power loss or unsafe removal. The app cannot safely clean up a path that may now belong to another device, so interrupted copies can leave staging folders.
- Only the database and archive are backed up. App preferences and manually stored files elsewhere in the library root are excluded. Use independent backup destinations and test a restore before relying on them.
