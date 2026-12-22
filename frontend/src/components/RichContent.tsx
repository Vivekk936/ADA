import { useState, type JSX } from 'react'
import { resolveBackendUrl } from '../api'
import { MermaidDiagram } from './MermaidDiagram'

interface RichContentProps {
  text: string
  onOpenCitation?: (filename: string, page: number) => void
  onOpenImage?: (src: string, caption?: string) => void
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const cells = trimmed.replace(/^\||\|$/g, '').split('|')
  return cells.length >= 1 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c))
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())
}

function parseAlignment(sepLine: string): ('left' | 'center' | 'right')[] {
  return parseTableRow(sepLine).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    return 'left'
  })
}

function toCsv(headers: string[], rows: string[][]): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return [headers, ...rows].map((r) => r.map(esc).join(',')).join('\n')
}

function StyledTable({
  headers,
  rows,
  align,
  onOpenCitation,
}: {
  headers: string[]
  rows: string[][]
  align?: ('left' | 'center' | 'right')[]
  onOpenCitation?: (filename: string, page: number) => void
}) {
  const [copied, setCopied] = useState(false)

  function handleCopyCsv() {
    navigator.clipboard?.writeText(toCsv(headers, rows)).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-neutral-700/80 bg-neutral-900/70">
      <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-1 text-[11px] text-neutral-400">
        <span>
          Table · {rows.length} row{rows.length === 1 ? '' : 's'}
        </span>
        <button
          type="button"
          onClick={handleCopyCsv}
          className="rounded px-1.5 py-0.5 transition hover:bg-neutral-800 hover:text-neutral-200"
        >
          {copied ? 'Copied CSV' : 'Copy CSV'}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-xs">
          <thead>
            <tr className="bg-neutral-800/80">
              {headers.map((h, i) => (
                <th
                  key={i}
                  style={{ textAlign: align?.[i] ?? 'left' }}
                  className="border-b border-neutral-700 px-3 py-2 font-semibold text-neutral-200"
                >
                  {renderInline(h, onOpenCitation)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className={ri % 2 === 1 ? 'bg-neutral-900/40' : ''}>
                {headers.map((_, ci) => (
                  <td
                    key={ci}
                    style={{ textAlign: align?.[ci] ?? 'left' }}
                    className="border-b border-neutral-800/70 px-3 py-2 align-top text-neutral-300"
                  >
                    {renderInline(row[ci] ?? '', onOpenCitation)}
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

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  function handleCopy() {
    navigator.clipboard?.writeText(code).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-neutral-700/80 bg-black/50">
      <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-1 text-[11px] text-neutral-400">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="rounded px-1.5 py-0.5 transition hover:bg-neutral-800 hover:text-neutral-200"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs text-neutral-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function renderInline(
  text: string,
  onOpenCitation?: (filename: string, page: number) => void,
): (string | JSX.Element)[] {
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^[\]:]+\.(?:pdf|docx|xlsx|xlsm|pptx|csv|tsv|txt|md|json|html|png|jpg|jpeg):\d+\]|\[[^\]]+\]\([^)]+\))/gi
  return text.split(pattern).map((part, i) => {
    if (!part) return part
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="rounded bg-black/40 px-1 py-0.5 text-xs text-amber-200">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={i}>{part.slice(1, -1)}</em>
    }
    const cite = part.match(/^\[([^[\]:]+):(\d+)\]$/)
    if (cite) {
      const filename = cite[1].trim()
      const page = Number(cite[2])
      return (
        <button
          key={i}
          type="button"
          onClick={() => onOpenCitation?.(filename, page)}
          title={`View ${filename} page ${page}`}
          className="mx-0.5 inline-flex items-center rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent transition hover:bg-accent/25"
        >
          {filename}:p.{page}
        </button>
      )
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
    if (link) {
      const href = link[2]
      return (
        <a
          key={i}
          href={resolveBackendUrl(href)}
          target="_blank"
          rel="noreferrer"
          className="text-accent underline decoration-accent/50 underline-offset-2 hover:text-accent-strong"
        >
          {link[1]}
        </a>
      )
    }
    return part
  })
}

function renderMarkdownBlocks(
  text: string,
  onOpenCitation?: (filename: string, page: number) => void,
  onOpenImage?: (src: string, caption?: string) => void,
): JSX.Element[] {
  const lines = text.split(/\r?\n/)
  const out: JSX.Element[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(<hr key={i} className="my-3 border-neutral-700/70" />)
      i++
      continue
    }

    // Standalone Markdown image: ![alt](url)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
    if (imgMatch) {
      const src = resolveBackendUrl(imgMatch[2].trim())
      const alt = imgMatch[1].trim()
      out.push(
        <figure key={i} className="my-2 overflow-hidden rounded-xl border border-neutral-700/80 bg-neutral-900/70">
          <img
            src={src}
            alt={alt}
            onClick={() => onOpenImage?.(src, alt)}
            className="max-h-72 w-full cursor-zoom-in object-contain bg-neutral-950/60 p-2"
          />
          {alt && <figcaption className="border-t border-neutral-800 px-3 py-1.5 text-[11px] text-neutral-400">{alt}</figcaption>}
        </figure>,
      )
      i++
      continue
    }

    // Markdown table: header row + separator row + body rows
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(trimmed)
      const align = parseAlignment(lines[i + 1])
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(parseTableRow(lines[i]))
        i++
      }
      out.push(
        <StyledTable key={`tbl-${i}`} headers={headers} rows={rows} align={align} onOpenCitation={onOpenCitation} />,
      )
      continue
    }

    // Heading
    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/)
    if (heading) {
      const level = heading[1].length
      const cls =
        level === 1
          ? 'mt-3 mb-1.5 text-base font-semibold text-white'
          : level === 2
            ? 'mt-2.5 mb-1 text-sm font-semibold text-neutral-100'
            : 'mt-2 mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-300'
      out.push(
        <p key={i} className={cls}>
          {renderInline(heading[2], onOpenCitation)}
        </p>,
      )
      i++
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      out.push(
        <blockquote
          key={`bq-${i}`}
          className="my-2 border-l-2 border-accent/70 bg-neutral-900/50 py-1.5 pl-3 pr-2 text-xs italic text-neutral-300"
        >
          {qLines.map((ql, qi) => (
            <span key={qi}>
              {qi > 0 && <br />}
              {renderInline(ql, onOpenCitation)}
            </span>
          ))}
        </blockquote>,
      )
      continue
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''))
        i++
      }
      out.push(
        <ul key={`ul-${i}`} className="my-1.5 list-disc space-y-1 pl-5">
          {items.map((it, li) => (
            <li key={li}>{renderInline(it, onOpenCitation)}</li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      out.push(
        <ol key={`ol-${i}`} className="my-1.5 list-decimal space-y-1 pl-5">
          {items.map((it, li) => (
            <li key={li}>{renderInline(it, onOpenCitation)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph (consume until blank line or block starter)
    const pLines: string[] = []
    while (i < lines.length) {
      const cur = lines[i].trim()
      if (!cur) break
      if (
        pLines.length > 0 &&
        (/^(#{1,4}\s+|[-*]\s+|\d+\.\s+|>\s?|!\[)/.test(cur) ||
          (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])))
      ) {
        break
      }
      pLines.push(lines[i])
      i++
    }
    out.push(
      <p key={`p-${i}`} className={out.length > 0 ? 'mt-2 leading-relaxed' : 'leading-relaxed'}>
        {pLines.map((pl, li) => (
          <span key={li}>
            {li > 0 && <br />}
            {renderInline(pl, onOpenCitation)}
          </span>
        ))}
      </p>,
    )
  }

  return out
}

export function RichContent({ text, onOpenCitation, onOpenImage }: RichContentProps): JSX.Element {
  const parts = text.split(/(```[\s\S]*?```)/g)
  return (
    <div className="space-y-0.5 text-sm">
      {parts.map((part, i) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3)
          const nl = inner.indexOf('\n')
          const lang = nl === -1 ? '' : inner.slice(0, nl).trim().toLowerCase()
          const code = nl === -1 ? inner : inner.slice(nl + 1).replace(/\n$/, '')
          if (lang === 'mermaid') {
            return <MermaidDiagram key={i} code={code} />
          }
          return <CodeBlock key={i} lang={lang} code={code} />
        }
        return <div key={i}>{renderMarkdownBlocks(part, onOpenCitation, onOpenImage)}</div>
      })}
    </div>
  )
}
