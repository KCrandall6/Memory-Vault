# Recoverable media imports

Upload Memories saves each selected file independently. The queue still advances after a successful save and carries forward the selected metadata fields. Import results show saved files and failures. Use **Retry file** to finish the original submission with its saved details. Use **Discard pending import** to abandon it, then select the file again if you want to change the submitted details. Confirm you still have the original before discarding a pending copy. Deliberately selecting the same file again creates a new import.

After restarting or reconnecting the library, open **Upload Memories** to see pending work and recent completed imports. Only submitted files have recovery records. Unsubmitted queue entries and their drafts live in the renderer and are lost when the window closes. If the original was moved or changed before a verified copy was made, reconnect or restore the original file, or discard and start a new import.

## Recovery protocol

1. The app records a UUID, the selected source and submitted metadata in the active library’s SQLite import journal. The journal also records a source fingerprint before copying.
2. The file is copied into the library’s `.memory-vault-imports` directory on the same volume. Memory Vault checks byte counts, source stability, and SHA-256 equality, then flushes the staged file and records its verified size and digest. Incomplete staged bytes are removed after ordinary copy failures when the library is still available. After an interruption, Retry replaces unverified bytes and Discard removes them.
3. The app publishes the verified file under a unique UUID-based name in the media archive. It then uses one SQLite transaction for the media row, new collections, tags, people, associations, and the successful import receipt. No memory is visible until that transaction commits.
4. If the process stops between publication and the database commit, the pending import still identifies the published file. Retry checks its recorded size and digest and completes the transaction without copying it again. It can also reuse a verified staged file if publication did not occur. A completed operation returns the original recorded media ID on retry. Deleting a memory does not allow its old operation ID to create it again.
5. Discard removes the operation’s private staged file, or its published file after verifying the digest and checking that the catalog does not reference it. A changed or unexpected file is left for inspection. Memory Vault checks the active library identity around each asynchronous stage and before publishing or cleaning up.

Backup and import use the same operation gate within one app process. A backup or shareable copy blocks import changes while it runs. A copy can proceed with an unpublished staged file, which stays outside the archive. If an interrupted import has an uncommitted file in the archive, resolve it with Retry or Discard first. Backup snapshots exclude the import journal and are compacted when necessary so pending source paths are not copied to recipients.

## Windows manual acceptance

Use a disposable profile and synthetic files. Repeat from an installed NSIS build on a clean VM and from signed AppX after the Store branch includes this work.

1. Select a synthetic image and PDF together. Save the first with a collection, person, tag, date and location. Check the selected carry-over fields on the second file, then save it. Verify two saved results, two archive files, search, preview and export. Select the same image again and verify that it can intentionally create a third memory.
2. Use a throwaway source folder on a spare drive. Disconnect it before saving, or rename the scratch source file. Check the file-specific error and verify there is no new memory. Reconnect or restore the source and use **Retry file**. Check that exactly one memory appears.
3. Simulate a copy interruption using a disposable virtual disk or the automated tests. For an interactive trial, exit only the disposable app while importing a large synthetic file, reopen it, and check **Upload Memories**. Verify that a pending item can be retried or discarded. Confirm the archive and database contain exactly the expected records after restart. Avoid forcing removal of a physical drive during a real write.
4. Use a disposable destination with simulated full capacity or write protection. Confirm that the error explains the failure and that retry is available after the condition is cleared. Run a backup against the same scratch library and verify that imports wait until the copy finishes.
5. Review Vault Settings for missing or orphaned files. Use SQLite integrity and foreign-key checks on a scratch copy. Check that a verified backup lacks pending imports and that the restored library can still preview and export its committed media.

## Limits

- Filesystem publication and the SQLite commit are separate operations. A pending verified file can be unindexed briefly and may appear in filesystem health checks. Pending imports are shown in Upload Memories after reopening the library. Do not manually delete or replace files identified by a pending operation during recovery.
- This coordinates one Memory Vault process. Do not point two running instances or an external editor at the same library. Truly simultaneous external changes and physical device or power loss can still cause filesystem damage. A hot or damaged SQLite rollback journal that prevents identity validation causes the app to refuse opening the library. Preserve the database and its journal together and recover from a verified backup or seek SQLite recovery on a disposable copy.
- A missing or changed original cannot be reconstructed from a partial stage. Without a verified copy, Retry needs the same source file. Archive names keep the original stem and extension, with an import UUID suffix.
