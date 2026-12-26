import { useEffect, useState } from 'react';
import { Alert, Button, Spinner } from 'react-bootstrap';
import { LibraryLocationHelp, SetupCard } from './GettingStartedPage';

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
    <SetupCard
      title={reconnectRequired ? 'Reconnect your Memory Vault Library' : 'Where Your Memories Live'}
      icon="folder2-open"
    >
      {reconnectRequired
        ? <p className="first-run-setup__lead">Connect your library’s drive. Under <strong>This PC</strong>, choose it by name and select its library folder.</p>
        : <LibraryLocationHelp />}

      {reconnectRequired && lastKnownPath && <p>Last known location <code className="text-break">{lastKnownPath}</code></p>}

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
    </SetupCard>
  );
}

export default FirstRunSetupPage;
