// src/pages/UploadPage.tsx
import { useState, useEffect, useRef, useCallback } from 'react';
import { Alert, Button, Container, Row, Col, Card } from 'react-bootstrap';
import FileSelector from '../components/upload/FileSelector';
import UploadQueue from '../components/upload/UploadQueue';
import MediaPreview from '../components/upload/MediaPreview';
import MetadataForm, {
  CarryOverOptions,
  MetadataDraft,
  MetadataSubmitPayload
} from '../components/upload/MetadataForm';
import { SelectedUploadFile } from '../types/upload';

// Define interfaces for your data structures
interface MediaType {
  id: number;
  name: string;
}

interface Collection {
  id: number;
  name: string;
  description?: string;
}

interface Tag {
  id: number;
  name: string;
}

interface Person {
  id: number;
  name: string;
}

const defaultCarryOverOptions: CarryOverOptions = {
  collection: true,
  captureDate: true,
  location: true,
  mediaTypeId: true,
  people: false,
  tags: false
};

const UploadPage = ({ onFinishSetup }: { onFinishSetup?: () => void }) => {
  const [selectedFiles, setSelectedFiles] = useState<SelectedUploadFile[]>([]);
  const [currentFile, setCurrentFile] = useState<SelectedUploadFile | null>(null);
  const [mediaTypes, setMediaTypes] = useState<MediaType[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [existingTags, setExistingTags] = useState<Tag[]>([]);
  const [existingPeople, setExistingPeople] = useState<Person[]>([]);
  const [metadataDrafts, setMetadataDrafts] = useState<Record<string, MetadataDraft>>({});
  const [carryOverOptions, setCarryOverOptions] = useState<CarryOverOptions>(defaultCarryOverOptions);
  const [batchTotal, setBatchTotal] = useState(0);
  const [savedInBatch, setSavedInBatch] = useState(0);
  const [statusMessage, setStatusMessage] = useState<
    { variant: 'success' | 'danger'; text: string } | null
  >(null);

  const fileIds = useRef(new WeakMap<SelectedUploadFile, string>());
  const submitted = useRef(new Map<string, MetadataSubmitPayload>());
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof window.electronAPI.listMediaImports>>>([]);
  const [results, setResults] = useState<Record<string, { fileName: string; error?: string }>>({});
  const [pendingError, setPendingError] = useState<string | null>(null);
  const getFileKey = (file: SelectedUploadFile) => fileIds.current.get(file) ?? file.name;

  const refreshPending = useCallback(async () => {
    try {
      setPending(await window.electronAPI.listMediaImports());
      setPendingError(null);
    } catch {
      setPendingError('Unable to load pending imports. Reconnect your library and reopen Upload Memories.');
    }
  }, []);
  useEffect(() => { void refreshPending(); }, [refreshPending]);

  const startSaving = () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  };
  const finishSaving = async () => {
    await refreshPending();
    busyRef.current = false;
    setBusy(false);
  };

  // Fetch reference data from database
  useEffect(() => {
    let isMounted = true;

    const fetchReferenceData = async () => {
      try {
        const fallbackMediaTypes: MediaType[] = [
          { id: 1, name: 'Image' },
          { id: 2, name: 'Video' },
          { id: 3, name: 'Document' },
          { id: 4, name: 'Audio' }
        ];

        const mediaTypesFromDb = await window.electronAPI
          .getMediaTypes()
          .catch((err: unknown) => {
            console.warn('Error fetching media types:', err);
            return [] as MediaType[];
          });

        const mediaTypesList =
          mediaTypesFromDb && mediaTypesFromDb.length > 0
            ? mediaTypesFromDb
            : fallbackMediaTypes;

        const collectionsList = await window.electronAPI
          .getCollections()
          .catch((err: unknown) => {
            console.warn('Error fetching collections:', err);
            return [] as Collection[];
          });

        const tagsListFromDb = await window.electronAPI
          .getTags()
          .catch((err: unknown) => {
            console.warn('Error fetching tags:', err);
            return [] as Tag[];
          });

        const peopleListFromDb = await window.electronAPI.getPeople().catch((error: unknown) => {
          console.warn('Error fetching people:', error);
          return [] as Person[];
        });

        if (!isMounted) {
          return;
        }

        setMediaTypes(mediaTypesList);
        setCollections(collectionsList);
        setExistingTags(tagsListFromDb || []);
        setExistingPeople(peopleListFromDb || []);
      } catch (error) {
        console.error('Error fetching reference data:', error);
      }
    };

    void fetchReferenceData();

    return () => {
      isMounted = false;
    };
  }, []);

  // Handle file selection
  const handleFilesSelected = (files: SelectedUploadFile[]) => {
    if (!files || files.length === 0 || busyRef.current) return;
    for (const file of files) fileIds.current.set(file, window.crypto.randomUUID());

    if (selectedFiles.length === 0) {
      setCarryOverOptions(defaultCarryOverOptions);
      setSavedInBatch(0);
      setBatchTotal(files.length);
    } else {
      setBatchTotal(prev => prev + files.length);
    }

    setSelectedFiles(prev => [...prev, ...files]);
    if (!currentFile && files.length > 0) {
      setCurrentFile(files[0]);
    }
  };
  
  // Handle selecting a file from the queue
  const handleFileSelect = (file: SelectedUploadFile) => {
    if (!busyRef.current) setCurrentFile(file);
  };
  
  // Handle saving metadata
  const handleSaveMetadata = async (details: MetadataSubmitPayload) => {
    if (!startSaving()) return;
    const operationId = getFileKey(details.file);
    const metadata = submitted.current.get(operationId) ?? details;
    submitted.current.set(operationId, metadata);
    try {
      const fileWithPath = metadata.file;
      if (!('path' in fileWithPath) || !fileWithPath.path) {
        throw new Error('File path missing from selected file');
      }
      // Prepare data for saving
      const data = {
        operationId,
        filePath: fileWithPath.path,
        metadata: {
          title: metadata.title,
          description: metadata.description,
          mediaTypeId: metadata.mediaTypeId,
          captureDate: metadata.captureDate,
          location: metadata.location,
          collectionId: metadata.collectionId,
          collection: metadata.collection ?? null,
          tags: metadata.tags,
          people: metadata.people
        }
      };
      
      
      // Send to Electron main process via IPC
      const result = await window.electronAPI.saveMedia(data);
      
      if (result.success) {
        submitted.current.delete(operationId);
        setResults(previous => ({ ...previous, [operationId]: { fileName: metadata.file.name } }));
        const savedFileIndex = selectedFiles.findIndex(f => f === metadata.file);
        // Remove the saved file from the queue
        const newSelectedFiles = selectedFiles.filter(f => f !== metadata.file);
        const nextFile =
          savedFileIndex >= 0 && savedFileIndex < selectedFiles.length - 1
            ? selectedFiles[savedFileIndex + 1]
            : newSelectedFiles[0] ?? null;

        setSelectedFiles(newSelectedFiles);
        setSavedInBatch(prev => prev + 1);

        if (metadata.file) {
          const savedKey = getFileKey(metadata.file);
          setMetadataDrafts(prev => {
            const nextDrafts = { ...prev };
            delete nextDrafts[savedKey];

            if (nextFile) {
              const nextKey = getFileKey(nextFile);
              const existingNextDraft = nextDrafts[nextKey];
              nextDrafts[nextKey] = {
                title: existingNextDraft?.title ?? nextFile.name.split('.')[0],
                description: existingNextDraft?.description ?? '',
                captureDate: carryOverOptions.captureDate
                  ? metadata.captureDate
                  : existingNextDraft?.captureDate ?? '',
                location: carryOverOptions.location
                  ? metadata.location
                  : existingNextDraft?.location ?? '',
                mediaTypeId: carryOverOptions.mediaTypeId
                  ? metadata.mediaTypeId
                  : existingNextDraft?.mediaTypeId ?? '',
                collectionId: carryOverOptions.collection
                  ? metadata.collectionId
                  : existingNextDraft?.collectionId ?? '',
                tags: carryOverOptions.tags ? metadata.tags : existingNextDraft?.tags ?? [],
                people: carryOverOptions.people ? metadata.people : existingNextDraft?.people ?? [],
                collection: carryOverOptions.collection
                  ? metadata.collection
                  : existingNextDraft?.collection ?? null
              };
            }

            return nextDrafts;
          });
        }

        // Select the next file or clear
        if (nextFile) {
          setCurrentFile(nextFile);
        } else {
          setCurrentFile(null);
          setCarryOverOptions(defaultCarryOverOptions);
          setBatchTotal(0);
          setSavedInBatch(0);
        }

        setStatusMessage({
          variant: 'success',
          text: hasNextMemoryAfterSave ? 'Memory saved. Add details for the next selected file.' : isMultiFileBatch ? 'All selected memories have been saved.' : 'Memory saved.'
        });
      } else {
        throw new Error(result.error || 'Something went wrong while saving this memory. Please try again.');
      }
    } catch (error) {
      console.error('Error saving file:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unable to finish this import.';
      setResults(previous => ({ ...previous, [operationId]: { fileName: metadata.file.name, error: errorMessage } }));
      setStatusMessage({
        variant: 'danger',
        text: errorMessage || 'Something went wrong while saving this memory. Please try again.'
      });
    } finally {
      await finishSaving();
    }
  };

  const handlePendingAction = async (id: string, fileName: string, action: 'retry' | 'discard') => {
    const local = submitted.current.get(id);
    if (action === 'retry' && local) {
      await handleSaveMetadata(local);
      return;
    }
    if (!startSaving()) return;
    try {
      const result = action === 'retry' ? await window.electronAPI.retryMediaImport(id) : await window.electronAPI.discardMediaImport(id);
      if (!result.success) throw new Error(result.error || 'Unable to finish this import action.');
      if (action === 'retry') {
        setResults(previous => ({ ...previous, [id]: { fileName } }));
      } else {
        submitted.current.delete(id);
        setResults(({ [id]: removed, ...remaining }) => { void removed; return remaining; });
        setMetadataDrafts(({ [id]: removed, ...remaining }) => { void removed; return remaining; });
        const remaining = selectedFiles.filter(file => getFileKey(file) !== id);
        if (remaining.length !== selectedFiles.length) {
          setSelectedFiles(remaining);
          setBatchTotal(total => total - 1);
          if (currentFile && getFileKey(currentFile) === id) setCurrentFile(remaining[0] ?? null);
        }
      }
    } catch (error) {
      setResults(previous => ({ ...previous, [id]: { fileName, error: error instanceof Error ? error.message : 'Unable to finish this import action.' } }));
    } finally {
      await finishSaving();
    }
  };

  const handleDraftChange = (file: SelectedUploadFile, draft: MetadataDraft) => {
    const key = getFileKey(file);
    setMetadataDrafts(prev => ({
      ...prev,
      [key]: draft
    }));
  };

  const currentDraft = currentFile ? metadataDrafts[getFileKey(currentFile)] : undefined;
  const currentFileIndex = currentFile ? selectedFiles.findIndex(file => file === currentFile) : -1;
  const hasNextMemoryAfterSave = selectedFiles.length > 1;
  const isMultiFileBatch = batchTotal > 1;
  const batchPosition = currentFileIndex >= 0 ? savedInBatch + currentFileIndex + 1 : undefined;
  const currentSubmitted = currentFile && submitted.current.has(getFileKey(currentFile));
  const displayedResults = { ...results };
  for (const item of pending) {
    if (item.saved) displayedResults[item.operationId] = { fileName: item.fileName };
    else displayedResults[item.operationId] ??= {
      fileName: item.fileName,
      error: 'Import interrupted. Retry this file or discard it.'
    };
  }
  const submitLabel = selectedFiles.length === 1
    ? isMultiFileBatch
      ? 'Finish Batch'
      : 'Save Memory'
    : 'Save & Continue';
  
  return (
    <Container fluid className="py-4">
      <h1 className="mb-4">Upload Memories</h1>

      {onFinishSetup && (
        <Alert variant="info">
          Start with one photo. Select it, add a title and short description, choose Image, then select <strong>Save Memory</strong>.
          {statusMessage?.variant === 'success' && selectedFiles.length === 0 && (
            <div className="mt-3"><Button onClick={onFinishSetup}>Finish setup</Button></div>
          )}
        </Alert>
      )}

      {statusMessage && (
        <Alert
          variant={statusMessage.variant}
          onClose={() => setStatusMessage(null)}
          dismissible
          className="mb-4"
        >
          {statusMessage.text}
        </Alert>
      )}
      
      {busy && <p role="status">Working on the selected import…</p>}
      {pendingError && <Alert variant="warning">{pendingError}</Alert>}
      {Object.keys(displayedResults).length > 0 && (
        <ul className="list-group mb-4" aria-label="Import results">
          {Object.entries(displayedResults).map(([id, result]) => (
            <li className="list-group-item" key={id}>
              <strong>{result.fileName}</strong> — {result.error ?? 'Saved'}
              {result.error && <div className="mt-1">
                <Button size="sm" disabled={busy} onClick={() => void handlePendingAction(id, result.fileName, 'retry')}>Retry file</Button>
                <Button size="sm" variant="outline-secondary" className="ms-2" disabled={busy}
                  onClick={() => void handlePendingAction(id, result.fileName, 'discard')}>Discard pending import</Button>
              </div>}
            </li>
          ))}
        </ul>
      )}
      <fieldset disabled={busy}>
      {selectedFiles.length === 0 ? (
        // Initial state: just the file selector
        <Row className="justify-content-center">
          <Col md={8} lg={6}>
            <FileSelector 
              onFilesSelected={handleFilesSelected}
              hasFiles={selectedFiles.length > 0}
            />
          </Col>
        </Row>
      ) : (
        // After files are selected: show the full interface
        <Row>
          {/* Left sidebar: Queue and file selector */}
          <Col md={3}>
            <Card className="mb-3">
              <Card.Header>
                <h5 className="mb-0">Selected Memories</h5>
              </Card.Header>
              <Card.Body className="p-0">
                <UploadQueue
                  files={selectedFiles}
                  currentFile={currentFile}
                  onFileSelect={handleFileSelect}
                />
              </Card.Body>
            </Card>
            
            <FileSelector 
              onFilesSelected={handleFilesSelected}
              hasFiles={selectedFiles.length > 0}
            />
          </Col>
          
          {/* Center: Preview */}
          <Col md={5}>
            <MediaPreview file={currentFile} />
          </Col>
          
          {/* Right sidebar: Metadata form */}
          <Col md={4}>
            <Card>
              <Card.Header>
                <h5 className="mb-0">Memory Details</h5>
              </Card.Header>
              <Card.Body>
                {currentSubmitted ? <p>Use Retry file to save these submitted details.</p> : <MetadataForm
                  key={currentFile ? getFileKey(currentFile) : 'no-file'}
                  file={currentFile}
                  onSave={handleSaveMetadata}
                  mediaTypes={mediaTypes}
                  collections={collections}
                  existingTags={existingTags}
                  existingPeople={existingPeople}
                  draft={currentDraft}
                  onDraftChange={draft => {
                    if (!currentFile) return;
                    handleDraftChange(currentFile, draft);
                  }}
                  carryOverOptions={carryOverOptions}
                  onCarryOverOptionsChange={setCarryOverOptions}
                  showCarryOverOptions={hasNextMemoryAfterSave}
                  batchPosition={batchPosition}
                  batchTotal={batchTotal}
                  submitLabel={submitLabel}
                />}
              </Card.Body>
            </Card>
          </Col>
        </Row>
      )}
      </fieldset>
    </Container>
  );
};

export default UploadPage;
