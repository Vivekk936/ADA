import { useEffect, useState } from 'react'
import {
  documentPageUrl,
  getDocumentInfo,
  getDocumentTables,
  resolveBackendUrl,
  type DocumentInfo,
  type DocumentTable,
} from '../api'

export interface CitationRef {
  filename: string
  page: number
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|tiff)$/i
const VISUAL_EXT_RE = /\.(pdf|png|jpe?g|webp|gif|bmp|tiff)$/i

function parseCitationRefs(citations: string[] = []): CitationRef[] {
  const seen = new Set<string>()
  const out: CitationRef[] = []
  for (const c of citations) {
    const m = c.match(/^\[?([^[\]:]+):(\d+)\]?$/)
    if (!m) continue
    const filename = m[1].trim()
    const page = Number(m[2])
    const key = `${filename}:${page}`
    if (!seen.has(key) && page >= 1) {
      seen.add(key)
      out.push({ filename, page })
    }
  }
  return out
}

function tableToCsv(t: DocumentTable): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return [t.headers, ...t.rows].map((r) => r.map(esc).join(',')).join('\n')
}

export function ExtractedTableCard({ table }: { table: DocumentTable }) {
  const [copied, setCopied] = useState(false)

  function handleCopy() {
    navigator.clipboard?.writeText(tableToCsv(table)).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="overflow-hidden rounded-xl border border-neutral-700/80 bg-neutral-900/70">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-800 px-3 py-1.5 text-[11px]">
        <span className="truncate font-medium text-neutral-200">{table.title}</span>
        <div className="flex shrink-0 items-center gap-2 text-neutral-500">
          <span>
            {table.total_rows} row{table.total_rows === 1 ? '' : 's'}
            {table.truncated ? ' (preview)' : ''}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="rounded px-1.5 py-0.5 text-neutral-400 transition hover:bg-neutral-800 hover:text-neutral-200"
          >
            {copied ? 'Copied' : 'CSV'}
          </button>
        </div>
      </div>
      <div className="max-h-64 overflow-auto">
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-neutral-800">
            <tr>
              {table.headers.map((h, i) => (
                <th key={i} className="border-b border-neutral-700 px-2.5 py-1.5 text-left font-medium text-neutral-200">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, ri) => (
              <tr key={ri} className={ri % 2 === 1 ? 'bg-neutral-900/50' : ''}>
                {table.headers.map((_, ci) => (
                  <td key={ci} className="border-b border-neutral-800/70 px-2.5 py-1.5 text-neutral-300">
                    {row[ci] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function MessageDocumentVisuals({
  citations,
  onOpenImage,
  onInspectFile,
}: {
  citations?: string[]
  onOpenImage: (src: string, caption?: string) => void
  onInspectFile: (filename: string, page?: number) => void
}) {
  const refs = parseCitationRefs(citations)
  const visualRefs = refs.filter((r) => VISUAL_EXT_RE.test(r.filename)).slice(0, 6)
  const uniqueFiles = Array.from(new Set(refs.map((r) => r.filename)))

  const [showTables, setShowTables] = useState(false)
  const [loadingTables, setLoadingTables] = useState(false)
  const [tablesByFile, setTablesByFile] = useState<Record<string, DocumentTable[]>>({})

  if (refs.length === 0) return null

  async function toggleTables() {
    const next = !showTables
    setShowTables(next)
    if (!next || Object.keys(tablesByFile).length > 0) return
    setLoadingTables(true)
    const results: Record<string, DocumentTable[]> = {}
    await Promise.all(
      uniqueFiles.map(async (fn) => {
        try {
          const res = await getDocumentTables(fn, 6, 30)
          if (res.tables.length > 0) results[fn] = res.tables
        } catch {
          // Non-fatal: some files have no extractable tables.
        }
      }),
    )
    setTablesByFile(results)
    setLoadingTables(false)
  }

  const allTables = Object.entries(tablesByFile)

  return (
    <div className="mt-3 space-y-2 border-t border-neutral-700/60 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-400">
        <span>From uploaded files</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={toggleTables}
            className="rounded-md border border-neutral-700 px-2 py-0.5 text-[11px] text-neutral-300 transition hover:border-accent hover:text-accent"
          >
            {showTables ? 'Hide tables' : 'Show extracted tables'}
          </button>
          {uniqueFiles.slice(0, 3).map((fn) => (
            <button
              key={fn}
              type="button"
              onClick={() => onInspectFile(fn)}
              className="max-w-[160px] truncate rounded-md border border-neutral-700 px-2 py-0.5 text-[11px] text-neutral-300 transition hover:border-accent hover:text-accent"
              title={`Browse diagrams & tables in ${fn}`}
            >
              {fn}
            </button>
          ))}
        </div>
      </div>

      {visualRefs.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {visualRefs.map((r) => {
            const url = documentPageUrl(r.filename, r.page, 1.0)
            const fullUrl = documentPageUrl(r.filename, r.page, 2.0)
            const caption = IMAGE_EXT_RE.test(r.filename) ? r.filename : `${r.filename} — Page ${r.page}`
            return (
              <button
                key={`${r.filename}:${r.page}`}
                type="button"
                onClick={() => onOpenImage(fullUrl, caption)}
                className="group relative w-32 shrink-0 overflow-hidden rounded-lg border border-neutral-700/80 bg-neutral-950 text-left transition hover:border-accent"
              >
                <img
                  src={url}
                  alt={caption}
                  loading="lazy"
                  className="h-24 w-full object-cover object-top transition group-hover:scale-[1.03]"
                />
                <div className="truncate border-t border-neutral-800 px-2 py-1 text-[10px] text-neutral-300">
                  p.{r.page} · {r.filename}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {showTables && (
        <div className="space-y-2 pt-1">
          {loadingTables && <p className="text-xs text-neutral-500">Extracting tables from uploaded files…</p>}
          {!loadingTables && allTables.length === 0 && (
            <p className="text-xs text-neutral-500">No structured tables detected in the cited files.</p>
          )}
          {allTables.map(([fn, tbls]) => (
            <div key={fn} className="space-y-2">
              <p className="text-[11px] font-medium text-neutral-400">{fn}</p>
              {tbls.map((t, ti) => (
                <ExtractedTableCard key={`${fn}-${ti}`} table={t} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function DocumentExplorerModal({
  filename,
  initialPage,
  onClose,
  onOpenImage,
}: {
  filename: string
  initialPage?: number
  onClose: () => void
  onOpenImage: (src: string, caption?: string) => void
}) {
  const [info, setInfo] = useState<DocumentInfo | null>(null)
  const [tables, setTables] = useState<DocumentTable[]>([])
  const [page, setPage] = useState(initialPage ?? 1)
  const [tab, setTab] = useState<'diagrams' | 'tables'>('diagrams')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([getDocumentInfo(filename), getDocumentTables(filename, 12, 50)])
      .then(([iRes, tRes]) => {
        if (cancelled) return
        setInfo(iRes)
        setTables(tRes.tables)
        if (!iRes.can_render_pages && iRes.images.length === 0 && tRes.tables.length > 0) {
          setTab('tables')
        }
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load document preview')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [filename])

  const maxPage = info?.pages || 1
  const safePage = Math.max(1, Math.min(page, maxPage))

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-neutral-700 bg-neutral-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-neutral-800 px-4 py-3">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-neutral-100">{filename}</h3>
            {info && (
              <p className="text-xs text-neutral-500">
                {info.pages > 0 ? `${info.pages} page${info.pages === 1 ? '' : 's'} · ` : ''}
                {tables.length} table{tables.length === 1 ? '' : 's'} · {info.images.length} embedded diagram
                {info.images.length === 1 ? '' : 's'}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('diagrams')}
              className={`rounded-lg px-2.5 py-1 text-xs transition ${
                tab === 'diagrams' ? 'bg-accent text-neutral-950 font-medium' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
              }`}
            >
              Pages &amp; Diagrams
            </button>
            <button
              type="button"
              onClick={() => setTab('tables')}
              className={`rounded-lg px-2.5 py-1 text-xs transition ${
                tab === 'tables' ? 'bg-accent text-neutral-950 font-medium' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
              }`}
            >
              Tables ({tables.length})
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-neutral-400 transition hover:bg-neutral-800 hover:text-white"
              aria-label="Close preview"
            >
              ×
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {loading && <p className="text-sm text-neutral-500">Loading document diagrams and tables…</p>}
          {error && <p className="text-sm text-red-400">{error}</p>}

          {!loading && !error && tab === 'diagrams' && (
            <div className="space-y-4">
              {info?.can_render_pages && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-neutral-400">
                    <span>
                      Page {safePage} of {maxPage}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded border border-neutral-700 px-2 py-0.5 transition hover:border-accent disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= maxPage}
                        onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
                        className="rounded border border-neutral-700 px-2 py-0.5 transition hover:border-accent disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                  <div className="flex justify-center overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 p-2">
                    <img
                      src={documentPageUrl(filename, safePage, 1.5)}
                      alt={`${filename} page ${safePage}`}
                      onClick={() => onOpenImage(documentPageUrl(filename, safePage, 2.2), `${filename} — Page ${safePage}`)}
                      className="max-h-[60vh] cursor-zoom-in rounded object-contain"
                    />
                  </div>
                </div>
              )}

              {info && info.images.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-medium text-neutral-300">Embedded images &amp; diagrams</p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {info.images.map((img) => {
                      const src = resolveBackendUrl(img.url)
                      return (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => onOpenImage(src, `${filename} — ${img.label}`)}
                          className="overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900 text-left transition hover:border-accent"
                        >
                          <img src={src} alt={img.label} className="h-32 w-full object-contain bg-neutral-950 p-1" />
                          <p className="truncate border-t border-neutral-800 px-2 py-1 text-[11px] text-neutral-400">
                            {img.label}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {info && !info.can_render_pages && info.images.length === 0 && (
                <p className="text-sm text-neutral-500">
                  No visual pages or embedded diagrams found for this file type. Check the Tables tab for structured data.
                </p>
              )}
            </div>
          )}

          {!loading && !error && tab === 'tables' && (
            <div className="space-y-3">
              {tables.length === 0 ? (
                <p className="text-sm text-neutral-500">No structured tables detected in this file.</p>
              ) : (
                tables.map((t, i) => <ExtractedTableCard key={i} table={t} />)
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function ImageLightbox({
  src,
  caption,
  onClose,
}: {
  src: string
  caption?: string
  onClose: () => void
}) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div className="relative flex max-h-[92vh] max-w-[92vw] flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          className="absolute -right-2 -top-2 flex h-8 w-8 items-center justify-center rounded-full border border-neutral-600 bg-neutral-900 text-lg text-neutral-200 hover:bg-neutral-800"
          aria-label="Close image"
        >
          ×
        </button>
        <img src={src} alt={caption || 'Preview'} className="max-h-[85vh] max-w-[90vw] rounded-lg border border-neutral-700 bg-neutral-950 object-contain" />
        {caption && <p className="text-xs text-neutral-300">{caption}</p>}
      </div>
    </div>
  )
}
