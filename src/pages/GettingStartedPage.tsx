import { useEffect, useRef, type ReactNode } from 'react';
import { Card } from 'react-bootstrap';
import './FirstRunSetupPage.css';

export function SetupCard({ title, icon, children }: { title: string; icon: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, [title]);

  return (
    <main className="first-run-setup">
      <Card className="first-run-setup__card">
        <Card.Body>
          <div className="first-run-setup__icon" aria-hidden="true"><i className={`bi bi-${icon}`} /></div>
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {children}
        </Card.Body>
      </Card>
    </main>
  );
}

export function LibraryLocationHelp() {
  return (
    <>
      <p className="first-run-setup__lead">Choose a drive for your Memory Vault Library. Memory Vault copies the files you add into that library. Your originals stay where they are, and your memories stay on your drive.</p>
      <p>If this is a prepared gift drive, plug it in and choose <strong>Open an Existing Library</strong>. In the folder picker, select <strong>This PC</strong>, then the drive by its name. You can select the drive itself if the <strong>Memory Vault Library</strong> folder is right inside it.</p>
      <p>Leave the drive connected while you use Memory Vault.</p>
    </>
  );
}

export default function GettingStartedPage() {
  return (
    <section className="mx-auto first-run-setup__help" aria-labelledby="getting-started-heading">
      <h1 id="getting-started-heading">Getting Started</h1>
      <h2>Where your memories live</h2>
      <p>Memory Vault keeps your memories on the drive you chose for your library. Adding a memory copies the file into the library and leaves the original where it was. No files are uploaded to the cloud.</p>
      <h2>Add and find memories</h2>
      <p>Choose <strong>Upload</strong> to add a photo or document. You can add a date, description, people, collection, and tags. Use <strong>Search</strong> or <strong>Browse</strong> to find it again.</p>
      <h2>Keep a backup on another drive</h2>
      <p>Open <strong>More → Vault Settings</strong>. In <strong>Backup, Restore &amp; Copy</strong>, choose <strong>Create Backup</strong> and wait for Memory Vault to verify it. Choose <strong>Restore from Backup</strong> if you need to make a new working library from a backup.</p>
      <h2>Reconnect your drive</h2>
      <p>If Memory Vault asks you to reconnect, plug the drive back in and choose <strong>Reconnect existing library</strong>. Find it by the drive’s name under <strong>This PC</strong>, even if its letter changed.</p>
    </section>
  );
}
