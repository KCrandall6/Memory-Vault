import { useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner } from 'react-bootstrap';
import './FirstRunSetupPage.css';

type FirstRunSetupPageProps = {
  onLibraryReady: () => Promise<void>;
  reconnectRequired: boolean;
  lastKnownPath: string | null;
};

function FirstRunSetupPage({ onLibraryReady, reconnectRequired, lastKnownPath }: FirstRunSetupPageProps) {
  const [busyAction, setBusyAction] = useState<'create' | 'open' | 'restore' | null>(null);
  const [progress, setProgress] = useState('');
  useEffect(() => window.electronAPI.onVaultTransferProgress((update) => setProgress(update.phase)), []);
  const [error, setError] = useState<string | null>(null);

  const chooseLibrary = async (action: 'create' | 'open' | 'restore') => {
    setBusyAction(action);
    setError(null);
    setProgress('');

    try {
      const result = action === 'create'
        ? await window.electronAPI.chooseCreateNewLibrary()
        : action === 'open'
          ? await window.electronAPI.chooseOpenExistingLibrary()
          : await window.electronAPI.restoreVaultBackup();

      if (result.canceled) return;
      if (!result.success) {
        throw new Error(result.error || 'Unable to prepare your Memory Vault Library.');
      }

      await onLibraryReady();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to prepare your Memory Vault Library.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <main className="first-run-setup">
      <Card className="first-run-setup__card">
        <Card.Body>
          <div className="first-run-setup__icon"><i className="bi bi-archive" /></div>
          <h1>{reconnectRequired ? 'Reconnect your Memory Vault Library' : 'Welcome to Memory Vault'}</h1>
          <p className="first-run-setup__lead">
            {reconnectRequired
              ? 'Your expected library is unavailable or needs to be selected again. Connect its drive and choose the folder that contains your database and archive.'
              : 'Choose where you want to keep your Memory Vault Library. This is where your memories and details will be stored.'}
          </p>

          {reconnectRequired && lastKnownPath && <p>Last known location <code>{lastKnownPath}</code></p>}

          {error && <Alert variant="danger">{error}</Alert>}
          {busyAction === 'restore' && <p role="status">{progress || 'Choose a backup and restore destination…'}</p>}

          <div className="first-run-setup__actions">
            {!reconnectRequired && <Button size="lg" onClick={() => chooseLibrary('create')} disabled={busyAction !== null}>
              {busyAction === 'create' ? <Spinner size="sm" /> : <i className="bi bi-folder-plus" />}
              Create a New Library
            </Button>}
            <Button size="lg" variant="outline-primary" onClick={() => chooseLibrary('open')} disabled={busyAction !== null}>
              {busyAction === 'open' ? <Spinner size="sm" /> : <i className="bi bi-folder2-open" />}
              {reconnectRequired ? 'Reconnect existing library' : 'Open an Existing Library'}
            </Button>
            <Button size="lg" variant="outline-primary" onClick={() => chooseLibrary('restore')} disabled={busyAction !== null}>
              Restore from Backup
            </Button>
          </div>

          <p className="first-run-setup__note">
            Your Memory Vault Library is separate from the Memory Vault app, so your family archive can stay safe when the app is installed or updated.
          </p>
        </Card.Body>
      </Card>
    </main>
  );
}

export default FirstRunSetupPage;
