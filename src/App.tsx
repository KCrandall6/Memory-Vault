// src/App.tsx
import { useEffect, useState } from 'react';
import { HashRouter, Navigate, Routes, Route } from 'react-router-dom';
import Layout from './components/layout/Layout';
import HomePage from './pages/HomePage';
import UploadPage from './pages/UploadPage';
import SearchPage from './pages/SearchPage';
import MediaPage from './pages/MediaPage';
import RecentUploadsPage from './pages/RecentUploadsPage';
import VaultSettingsPage from './pages/VaultSettingsPage';
import FirstRunSetupPage from './pages/FirstRunSetupPage';
import { BrowseCollectionsPage, BrowseDatesPage, BrowsePeoplePage, BrowseTagsPage } from './pages/BrowsePages';
import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';

function App() {
  type LibraryStatus = Awaited<ReturnType<typeof window.electronAPI.getLibraryStatus>>;
  const [libraryStatus, setLibraryStatus] = useState<LibraryStatus | null>(null);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await window.electronAPI.getLibraryStatus();
        if (!stopped) {
          setLibraryStatus((current) => current?.configured === status.configured &&
            current.reconnectRequired === status.reconnectRequired && current.activeLibraryPath === status.activeLibraryPath
            ? current : status);
        }
      } catch {
        if (!stopped) setLibraryStatus({ configured: false, reconnectRequired: true, activeLibraryPath: null, paths: null });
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

  if (libraryStatus === null) {
    return <div className="app-loading">Preparing Memory Vault…</div>;
  }

  if (!libraryStatus.configured) {
    return <FirstRunSetupPage
      reconnectRequired={libraryStatus.reconnectRequired}
      lastKnownPath={libraryStatus.activeLibraryPath}
      onLibraryReady={async () => setLibraryStatus(await window.electronAPI.getLibraryStatus())}
    />;
  }

  return (
    // Electron loads the packaged renderer from file://, so hash routing keeps
    // React Router from treating the app.asar index.html path as an app route.
    <HashRouter key={libraryStatus.activeLibraryPath}>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="upload" element={<UploadPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="recent-uploads" element={<RecentUploadsPage />} />
          <Route path="browse/collections" element={<BrowseCollectionsPage />} />
          <Route path="browse/people" element={<BrowsePeoplePage />} />
          <Route path="browse/tags" element={<BrowseTagsPage />} />
          <Route path="browse/dates" element={<BrowseDatesPage />} />
          <Route path="media/:id" element={<MediaPage />} />
          <Route path="vault-settings" element={<VaultSettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

export default App;