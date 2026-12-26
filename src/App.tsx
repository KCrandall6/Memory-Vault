import { useEffect, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import { HashRouter, Navigate, Routes, Route } from 'react-router-dom';
import Layout from './components/layout/Layout';
import HomePage from './pages/HomePage';
import UploadPage from './pages/UploadPage';
import SearchPage from './pages/SearchPage';
import MediaPage from './pages/MediaPage';
import RecentUploadsPage from './pages/RecentUploadsPage';
import VaultSettingsPage from './pages/VaultSettingsPage';
import FirstRunSetupPage from './pages/FirstRunSetupPage';
import GettingStartedPage, { SetupCard } from './pages/GettingStartedPage';
import { BrowseCollectionsPage, BrowseDatesPage, BrowsePeoplePage, BrowseTagsPage } from './pages/BrowsePages';
import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';

type LibraryStatus = Awaited<ReturnType<typeof window.electronAPI.getLibraryStatus>>;
type SetupStep = 'welcome' | 'library' | 'first-memory' | 'upload' | 'ready' | 'finished';

function App() {
  const [libraryStatus, setLibraryStatus] = useState<LibraryStatus | null>(null);
  const [setupStep, setSetupStep] = useState<SetupStep>('welcome');
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState(false);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await window.electronAPI.getLibraryStatus();
        if (!stopped) {
          if (status.reconnectRequired) setSetupStep('finished');
          setLibraryStatus((current) => current?.configured === status.configured &&
            current.reconnectRequired === status.reconnectRequired &&
            current.activeLibraryPath === status.activeLibraryPath &&
            current.onboardingCompleted === status.onboardingCompleted
            ? current : status);
        }
      } catch {
        if (!stopped) setLibraryStatus({
          configured: false,
          reconnectRequired: true,
          onboardingCompleted: false,
          activeLibraryPath: null,
          paths: null
        });
      } finally {
        pending = false;
      }
    };
    void refresh();
    const monitor = window.setInterval(refresh, 2000);
    return () => {
      stopped = true;
      window.clearInterval(monitor);
    };
  }, []);

  const finishSetup = async () => {
    setFinishing(true);
    setFinishError(false);
    try {
      await window.electronAPI.completeOnboarding();
      window.location.hash = '/';
      setSetupStep('finished');
    } catch {
      setFinishError(true);
    } finally {
      setFinishing(false);
    }
  };

  if (libraryStatus === null) {
    return <div className="app-loading" role="status">Preparing Memory Vault…</div>;
  }

  if (!libraryStatus.configured) {
    if (setupStep === 'welcome' && !libraryStatus.reconnectRequired && !libraryStatus.onboardingCompleted) {
      return (
        <SetupCard title="Welcome to Memory Vault" icon="archive">
          <p className="first-run-setup__lead">Keep your family’s photographs, documents, and special memories organized and stored privately on your own drive.</p>
          <div className="first-run-setup__actions">
            <Button size="lg" onClick={() => setSetupStep('library')}>Get Started</Button>
          </div>
        </SetupCard>
      );
    }

    return <FirstRunSetupPage
      reconnectRequired={libraryStatus.reconnectRequired}
      lastKnownPath={libraryStatus.activeLibraryPath}
      onLibraryReady={async () => {
        const status = await window.electronAPI.getLibraryStatus();
        if (status.configured) {
          setSetupStep(libraryStatus.reconnectRequired || status.onboardingCompleted ? 'finished' : 'first-memory');
        }
        setLibraryStatus(status);
      }}
    />;
  }

  if (setupStep === 'first-memory') {
    return (
      <SetupCard title="Add Your First Memory" icon="image">
        <p className="first-run-setup__lead">Start with a photograph. Add a date, description, people, collection, or tags so it’s easy to find again.</p>
        <div className="first-run-setup__actions">
          <Button size="lg" onClick={() => {
            window.location.hash = '/upload';
            setSetupStep('upload');
          }}>Add Memories</Button>
          <Button size="lg" variant="outline-primary" onClick={() => setSetupStep('ready')}>Do This Later</Button>
        </div>
      </SetupCard>
    );
  }

  if (setupStep === 'ready') {
    return (
      <SetupCard title="You’re Ready!" icon="check-lg">
        <p className="first-run-setup__lead">Your library is connected. From Home, you can add, search, and browse your memories.</p>
        <p>Keep a verified backup on a separate drive. Find backup tools in <strong>More → Vault Settings</strong>.</p>
        {finishError && <Alert variant="danger">Memory Vault couldn’t save your setup. Try again.</Alert>}
        <div className="first-run-setup__actions">
          <Button size="lg" disabled={finishing} onClick={() => void finishSetup()}>Go to Home</Button>
        </div>
      </SetupCard>
    );
  }

  return (
    // The packaged renderer uses file://, so routes live in the URL hash.
    <HashRouter key={libraryStatus.activeLibraryPath}>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="upload" element={<UploadPage onFinishSetup={setupStep === 'upload' ? () => setSetupStep('ready') : undefined} />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="recent-uploads" element={<RecentUploadsPage />} />
          <Route path="browse/collections" element={<BrowseCollectionsPage />} />
          <Route path="browse/people" element={<BrowsePeoplePage />} />
          <Route path="browse/tags" element={<BrowseTagsPage />} />
          <Route path="browse/dates" element={<BrowseDatesPage />} />
          <Route path="media/:id" element={<MediaPage />} />
          <Route path="vault-settings" element={<VaultSettingsPage />} />
          <Route path="getting-started" element={<GettingStartedPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

export default App;
