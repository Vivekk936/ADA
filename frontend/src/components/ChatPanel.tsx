import { useEffect, useRef, useState, type DragEvent } from 'react'
import { getSessionMessages, ingestFiles, streamChat, type AgentEvent, type ChatMessage } from '../api'
import { DocumentExplorerModal, ImageLightbox, MessageDocumentVisuals } from './DocumentVisuals'
import { RichContent } from './RichContent'

interface DisplayMessage extends ChatMessage {
  citations?: string[]
  artifacts?: string[]
}

const ACCEPTED_TYPES =
  '.pdf,.docx,.xlsx,.xlsm,.pptx,.csv,.tsv,.txt,.md,.json,.html,.png,.jpg,.jpeg'

const draftKey = (sessionId: string) => `ada:draft:${sessionId}`

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>|<think>[\s\S]*$/gi, '').trim()
}

function TypingIndicator() {
  return (
    <span className="flex items-center gap-1 py-0.5" aria-label="Working on complete answer">
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-neutral-400" style={{ animationDelay: '0ms' }} />
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-neutral-400" style={{ animationDelay: '150ms' }} />
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-neutral-400" style={{ animationDelay: '300ms' }} />
    </span>
  )
}

function Avatar({ role }: { role: 'user' | 'assistant' }) {
  if (role === 'assistant') {
    return (
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-neutral-950">
        A
      </div>
    )
  }
  return (
    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-neutral-700 text-xs font-semibold text-neutral-300">
      U
    </div>
  )
}

export function ChatPanel({ sessionId, onFirstMessage }: { sessionId: string; onFirstMessage: () => void }) {
  const [messages, setMessages] = useState<DisplayMessage[]>([])
  const [input, setInput] = useState(() => {
    try {
      return sessionStorage.getItem(draftKey(sessionId)) ?? ''
    } catch {
      return ''
    }
  })
  const [sending, setSending] = useState(false)
  const [ingestStatus, setIngestStatus] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [attachments, setAttachments] = useState<string[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [lightbox, setLightbox] = useState<{ src: string; caption?: string } | null>(null)
  const [explorer, setExplorer] = useState<{ filename: string; page?: number } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const dragDepthRef = useRef(0)

  useEffect(() => {
    getSessionMessages(sessionId).then((r) =>
      setMessages(
        r.messages.map((m) =>
          m.role === 'assistant' ? { ...m, content: stripThinking(m.content) } : m,
        ),
      ),
    )
  }, [sessionId])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, sending])

  // A run in flight belongs to the session it started in; switching away should not
  // leave a stream writing into a conversation the user is no longer looking at.
  useEffect(() => () => abortRef.current?.abort(), [sessionId])

  function handleInputChange(value: string) {
    setInput(value)
    try {
      if (value) sessionStorage.setItem(draftKey(sessionId), value)
      else sessionStorage.removeItem(draftKey(sessionId))
    } catch {
      // Private browsing / storage disabled — losing the draft is fine, not fatal.
    }
  }

  async function handleSend() {
    const text = input.trim()
    if (!text || sending) return
    const wasEmpty = messages.length === 0
    const currentAttachments = [...attachments]
    const displayContent = currentAttachments.length
      ? `${text}\n[Attached: ${currentAttachments.join(', ')}]`
      : text
    setMessages((prev) => [...prev, { role: 'user', content: displayContent }])
    handleInputChange('')
    setAttachments([])
    setSending(true)

    const controller = new AbortController()
    abortRef.current = controller
    let finalBuffer = ''
    let artifacts: string[] = []

    const onEvent = (e: AgentEvent) => {
      switch (e.t) {
        case 'token':
          finalBuffer += e.d ?? ''
          break
        case 'artifact':
          if (e.summary) artifacts = [...artifacts, e.summary]
          break
        case 'done': {
          const answer = stripThinking(e.answer ?? finalBuffer)
          setMessages((prev) => [
            ...prev,
            {
              role: 'assistant',
              content: answer,
              citations: e.citations,
              artifacts: e.artifacts?.length ? e.artifacts : artifacts,
            },
          ])
          break
        }
        case 'error':
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: `Something went wrong: ${e.message}` },
          ])
          break
        default:
          // Keep thinking, status, and tool events hidden; show only the complete answer.
          break
      }
    }

    try {
      await streamChat(sessionId, text, onEvent, controller.signal, currentAttachments)
      if (wasEmpty) onFirstMessage()
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', content: `Something went wrong: ${(err as Error).message}` },
        ])
      }
    } finally {
      setSending(false)
      abortRef.current = null
    }
  }

  function handleStop() {
    abortRef.current?.abort()
  }

  async function handleFiles(fileList: FileList | File[] | null) {
    const files = fileList ? Array.from(fileList) : []
    if (files.length === 0) return
    setUploading(true)
    setIngestStatus(`Uploading & indexing ${files.length} file${files.length === 1 ? '' : 's'}…`)
    try {
      const { ingested } = await ingestFiles(files)
      const indexedNames = ingested
        .filter((f) => f.state === 'indexed' && f.filename)
        .map((f) => f.filename)
      if (indexedNames.length > 0) {
        setAttachments((prev) => Array.from(new Set([...prev, ...indexedNames])))
      }
      setIngestStatus(
        ingested
          .map((f) => {
            if (f.state === 'unsupported') return `${f.filename}: unsupported file type`
            if (f.state === 'error') return `${f.filename}: ${f.error}`
            if (f.state === 'skipped') return `${f.filename}: ${f.error ?? 'skipped'}`
            if (f.duplicate) return `${f.filename}: ${f.message ?? 'already indexed'}`
            return `${f.filename}: ${f.pages} pages, ${f.chunks} chunks indexed`
          })
          .join(' · '),
      )
    } catch (err) {
      setIngestStatus(`Upload failed: ${(err as Error).message}`)
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  function handleDragEnter(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    dragDepthRef.current += 1
    setIsDragging(true)
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setIsDragging(false)
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    dragDepthRef.current = 0
    setIsDragging(false)
    if (e.dataTransfer.files?.length) {
      handleFiles(e.dataTransfer.files)
    }
  }

  return (
    <div
      className="relative flex h-full flex-col"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-neutral-950/85 backdrop-blur-sm">
          <div className="text-center">
            <p className="text-sm font-semibold text-accent">Drop files to upload &amp; attach</p>
            <p className="mt-1 text-xs text-neutral-400">PDF, DOCX, XLSX, PPTX, CSV, images, Markdown, and more</p>
          </div>
        </div>
      )}

      {/* Clean header — upload button lives inside the chat section composer below */}
      <div className="flex items-center justify-between border-b border-neutral-800/80 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-neutral-100">Document Q&amp;A</h2>
          <p className="text-xs text-neutral-500">
            Ask anything — Ada returns complete answers with tables, diagrams, and cited pages from your files.
          </p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        {messages.length === 0 && !sending && (
          <div className="mt-12 flex flex-col items-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-neutral-400">
              Use the upload icon in the message bar below (or drag and drop files here) to add documents.
              Answers include structured tables, visual diagrams, and source page previews.
            </p>
          </div>
        )}

        <div className="flex flex-col gap-4">
          {messages.map((m, i) => (
            <div key={i} className={`flex items-end gap-2 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              {m.role === 'assistant' && <Avatar role="assistant" />}
              <div
                className={`rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
                  m.role === 'user'
                    ? 'max-w-[75%] whitespace-pre-wrap bg-accent text-neutral-950'
                    : 'max-w-[88%] bg-neutral-800/90 text-neutral-100'
                }`}
              >
                {m.role === 'user' ? (
                  m.content
                ) : (
                  <RichContent
                    text={m.content}
                    onOpenCitation={(filename, page) => setExplorer({ filename, page })}
                    onOpenImage={(src, caption) => setLightbox({ src, caption })}
                  />
                )}

                {!!m.artifacts?.length && (
                  <div className="mt-2 rounded-lg bg-emerald-900/40 px-2 py-1 text-xs text-emerald-300">
                    {m.artifacts.join(' · ')}
                  </div>
                )}

                {m.role === 'assistant' && !!m.citations?.length && (
                  <MessageDocumentVisuals
                    citations={m.citations}
                    onOpenImage={(src, caption) => setLightbox({ src, caption })}
                    onInspectFile={(filename, page) => setExplorer({ filename, page })}
                  />
                )}
              </div>
              {m.role === 'user' && <Avatar role="user" />}
            </div>
          ))}

          {sending && (
            <div className="flex items-end justify-start gap-2">
              <Avatar role="assistant" />
              <div className="rounded-2xl bg-neutral-800/90 px-4 py-3 shadow-sm">
                <TypingIndicator />
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Chat section upload status + attachment chips (click chip to view diagrams & tables) */}
      {(ingestStatus || attachments.length > 0) && (
        <div className="space-y-1.5 border-t border-neutral-800/80 px-3 pt-2">
          {ingestStatus && (
            <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-400">
              <span className="truncate">{ingestStatus}</span>
              <button
                type="button"
                onClick={() => setIngestStatus(null)}
                className="shrink-0 text-neutral-600 hover:text-neutral-300"
                aria-label="Dismiss upload notice"
              >
                ×
              </button>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {attachments.map((name) => (
                <span
                  key={name}
                  className="flex items-center gap-1 rounded-full border border-neutral-700 bg-neutral-800/90 px-2.5 py-1 text-xs text-neutral-200"
                >
                  <button
                    type="button"
                    onClick={() => setExplorer({ filename: name })}
                    className="max-w-[180px] truncate transition hover:text-accent"
                    title={`Inspect diagrams & tables in ${name}`}
                  >
                    {name}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((n) => n !== name))}
                    className="ml-0.5 text-neutral-500 transition hover:text-neutral-200"
                    aria-label={`Remove ${name}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Composer with built-in Upload Files option */}
      <div className="flex items-center gap-2 border-t border-neutral-800/80 p-3">
        <div className="flex flex-1 items-center gap-1 rounded-full border border-neutral-700 bg-neutral-900 pl-2 pr-3 transition focus-within:border-accent">
          <label
            title="Upload files"
            aria-label="Upload files"
            className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-800 hover:text-accent ${
              uploading ? 'pointer-events-none animate-pulse opacity-60' : ''
            }`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </svg>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_TYPES}
              multiple
              disabled={uploading}
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
          </label>
          <input
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSend()}
            placeholder="Ask about your documents, tables, or diagrams..."
            className="flex-1 bg-transparent py-2.5 text-sm text-neutral-100 outline-none placeholder:text-neutral-500"
          />
        </div>
        <button
          onClick={sending ? handleStop : handleSend}
          aria-label={sending ? 'Stop' : 'Send'}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition active:scale-[0.96] ${
            sending ? 'bg-neutral-700 text-white hover:bg-neutral-600' : 'bg-accent text-neutral-950 hover:bg-accent-strong'
          }`}
        >
          {sending ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          )}
        </button>
      </div>

      {explorer && (
        <DocumentExplorerModal
          filename={explorer.filename}
          initialPage={explorer.page}
          onClose={() => setExplorer(null)}
          onOpenImage={(src, caption) => setLightbox({ src, caption })}
        />
      )}

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          caption={lightbox.caption}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}
