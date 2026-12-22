import { useEffect, useState, type ChangeEvent } from 'react'
import {
  applyMoves,
  deleteUploaded,
  getFolders,
  ingestFiles,
  listUploaded,
  pickFolder,
  refreshFolder,
  revokeFolder,
  type IndexStatus,
  type Suggestion,
  type UploadedFile,
} from '../api'

export function OrganizePanel() {
  const [uploads, setUploads] = useState<UploadedFile[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadNotice, setUploadNotice] = useState<string | null>(null)
  const [folders, setFolders] = useState<string[]>([])
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null)
  const [activeFolder, setActiveFolder] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [busyFolder, setBusyFolder] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applyNotice, setApplyNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function loadAll() {
    try {
      const [uploadRes, folderRes] = await Promise.all([listUploaded(), getFolders()])
      setUploads(uploadRes.uploads)
      setFolders(folderRes.granted)
      setIndexStatus(folderRes.index)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load documents from backend')
    }
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([listUploaded(), getFolders()])
      .then(([uploadRes, folderRes]) => {
        if (cancelled) return
        setUploads(uploadRes.uploads)
        setFolders(folderRes.granted)
        setIndexStatus(folderRes.index)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load documents from backend')
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = Array.from(event.target.files ?? [])
    if (selectedFiles.length === 0) return

    setUploading(true)
    setError(null)
    setUploadNotice(null)

    try {
      const result = await ingestFiles(selectedFiles)
      setUploadNotice(
        result.ingested
          .map((f) => {
            if (f.state === 'unsupported') return `${f.filename}: unsupported`
            if (f.state === 'error') return `${f.filename}: ${f.error ?? 'error'}`
            if (f.state === 'skipped') return `${f.filename}: ${f.error ?? 'skipped'}`
            if (f.duplicate) return `${f.filename}: ${f.message ?? 'already indexed'}`
            return `${f.filename}: ${f.pages} pages, ${f.chunks} chunks`
          })
          .join(' · '),
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploading(false)
      event.target.value = ''
    }
  }

  async function handleDeleteUpload(filename: string) {
    setError(null)
    try {
      await deleteUploaded(filename)
      setUploads((prev) => prev.filter((f) => f.filename !== filename))
      const folderRes = await getFolders()
      setIndexStatus(folderRes.index)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed')
    }
  }

  async function handlePickFolder() {
    setBusyFolder(true)
    setError(null)
    setApplyNotice(null)
    try {
      const res = await pickFolder()
      setFolders(res.granted)
      if (res.picked) {
        await handleRefreshFolder(res.picked)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pick folder')
    } finally {
      setBusyFolder(false)
    }
  }

  async function handleRefreshFolder(folder: string) {
    setBusyFolder(true)
    setError(null)
    setApplyNotice(null)
    try {
      const res = await refreshFolder(folder)
      setActiveFolder(folder)
      setIndexStatus(res.index)
      setSuggestions(res.suggestions)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to scan folder')
    } finally {
      setBusyFolder(false)
    }
  }

  async function handleRevokeFolder(folder: string) {
    setError(null)
    try {
      const res = await revokeFolder(folder)
      setFolders(res.granted)
      if (activeFolder === folder) {
        setActiveFolder(null)
        setSuggestions([])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke folder')
    }
  }

  async function handleApplySuggestions() {
    if (suggestions.length === 0) return
    setApplying(true)
    setError(null)
    setApplyNotice(null)
    try {
      const res = await applyMoves(suggestions)
      setApplyNotice(
        `Applied ${res.applied} move${res.applied === 1 ? '' : 's'}` +
          (res.skipped ? `, skipped ${res.skipped}` : '') +
          (res.errors.length ? ` (${res.errors.join('; ')})` : ''),
      )
      if (activeFolder) {
        const refreshed = await refreshFolder(activeFolder)
        setIndexStatus(refreshed.index)
        setSuggestions(refreshed.suggestions)
      } else {
        setSuggestions([])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply moves')
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-4">
      <div>
        <h2 className="text-lg font-semibold text-neutral-200">Documents &amp; Organize</h2>
        <p className="mt-1 text-sm text-neutral-500">
          Upload files to index them in Ada, or scan a granted folder for organization suggestions.
        </p>
        {indexStatus && (
          <p className="mt-2 text-xs text-neutral-400">
            Index: {indexStatus.indexed} indexed · {indexStatus.pending} pending · {indexStatus.chunks} chunks
            {indexStatus.current_file ? ` · indexing ${indexStatus.current_file}` : ''}
          </p>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-900 bg-red-950/30 p-3 text-xs text-red-400">{error}</div>
      )}

      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-neutral-300">Uploaded documents ({uploads.length})</h3>
          <label
            className={`cursor-pointer rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-neutral-950 transition hover:bg-accent-strong ${
              uploading ? 'pointer-events-none opacity-50' : ''
            }`}
          >
            {uploading ? 'Uploading...' : '+ Upload files'}
            <input
              type="file"
              accept=".pdf,.docx,.xlsx,.xlsm,.pptx,.csv,.tsv,.txt,.md,.json,.html,.png,.jpg,.jpeg"
              multiple
              onChange={handleUpload}
              className="hidden"
              disabled={uploading}
            />
          </label>
        </div>

        {uploadNotice && (
          <div className="mb-3 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2 text-xs text-neutral-400">
            {uploadNotice}
          </div>
        )}

        {uploads.length === 0 && !uploading ? (
          <p className="rounded-lg border border-dashed border-neutral-800 p-4 text-center text-xs text-neutral-500">
            No uploaded files yet.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {uploads.map((file) => (
              <div
                key={file.path}
                className="flex items-center justify-between gap-3 rounded-lg border border-neutral-800 bg-neutral-900/50 p-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-neutral-200">{file.filename}</p>
                  <p className="mt-0.5 text-xs text-neutral-500">
                    {file.state}
                    {file.state === 'indexed' ? ` · ${file.pages} pages · ${file.chunks} chunks` : ''}
                    {file.error ? ` · ${file.error}` : ''}
                  </p>
                </div>
                <button
                  onClick={() => handleDeleteUpload(file.filename)}
                  className="shrink-0 rounded px-2 py-1 text-xs text-neutral-500 transition hover:bg-neutral-800 hover:text-red-400"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="border-t border-neutral-800/80 pt-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-neutral-300">Granted folders ({folders.length})</h3>
          <button
            onClick={handlePickFolder}
            disabled={busyFolder}
            className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 transition hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {busyFolder ? 'Working...' : '+ Add folder'}
          </button>
        </div>

        {folders.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-800 p-4 text-center text-xs text-neutral-500">
            No folders granted yet.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {folders.map((folder) => (
              <div
                key={folder}
                className="flex items-center justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-900/50 p-3"
              >
                <p className="min-w-0 truncate text-xs text-neutral-300" title={folder}>
                  {folder}
                </p>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    onClick={() => handleRefreshFolder(folder)}
                    disabled={busyFolder}
                    className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-300 transition hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    Scan
                  </button>
                  <button
                    onClick={() => handleRevokeFolder(folder)}
                    className="rounded px-2 py-1 text-xs text-neutral-500 transition hover:bg-neutral-800 hover:text-red-400"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {applyNotice && (
          <div className="mt-3 rounded-lg border border-emerald-900 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
            {applyNotice}
          </div>
        )}

        {suggestions.length > 0 && (
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h4 className="text-xs font-medium text-neutral-300">
                Suggested moves ({suggestions.length})
              </h4>
              <button
                onClick={handleApplySuggestions}
                disabled={applying}
                className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-neutral-950 transition hover:bg-accent-strong disabled:opacity-50"
              >
                {applying ? 'Applying...' : 'Apply moves'}
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {suggestions.slice(0, 50).map((s) => (
                <div key={s.path} className="rounded border border-neutral-800 bg-neutral-900/40 px-3 py-2 text-xs">
                  <p className="truncate text-neutral-300">{s.path}</p>
                  <p className="mt-0.5 truncate text-neutral-500">
                    → {s.suggested_destination} ({s.reason})
                  </p>
                </div>
              ))}
              {suggestions.length > 50 && (
                <p className="text-xs text-neutral-500">Showing first 50 of {suggestions.length} suggestions.</p>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
