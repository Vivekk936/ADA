import { useMemo, useState } from 'react'

type FlowShape = 'rect' | 'round' | 'stadium' | 'diamond' | 'db'

interface FlowNode {
  id: string
  label: string
  shape: FlowShape
}

interface FlowEdge {
  from: string
  to: string
  label?: string
  dashed?: boolean
}

interface ParsedFlow {
  direction: 'TD' | 'LR'
  nodes: FlowNode[]
  edges: FlowEdge[]
}

interface ParsedSequence {
  participants: string[]
  messages: { from: string; to: string; text: string; dashed?: boolean }[]
}

interface ParsedPie {
  title: string
  slices: { label: string; value: number }[]
}

function cleanLabel(raw: string): string {
  return raw.replace(/^["'`]|["'`]$/g, '').replace(/<br\s*\/?>/gi, ' ').trim()
}

function parseNodeToken(raw: string): FlowNode | null {
  const token = raw.trim()
  if (!token) return null
  const patterns: [RegExp, FlowShape][] = [
    [/^([A-Za-z0-9_.-]+)\(\[(.*?)\]\)$/, 'stadium'],
    [/^([A-Za-z0-9_.-]+)\[\((.*?)\)\]$/, 'db'],
    [/^([A-Za-z0-9_.-]+)\[(.*?)\]$/, 'rect'],
    [/^([A-Za-z0-9_.-]+)\((.*?)\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\{(.*?)\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)$/, 'rect'],
  ]
  for (const [re, shape] of patterns) {
    const m = token.match(re)
    if (m) {
      const id = m[1]
      const label = cleanLabel(m[2] ?? id)
      return { id, label: label || id, shape }
    }
  }
  return null
}

function parseFlowchart(code: string): ParsedFlow | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'))
  if (!lines.length) return null

  const head = lines[0].match(/^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i)
  if (!head) return null
  const dirRaw = head[1].toUpperCase()
  const direction: 'TD' | 'LR' = dirRaw === 'LR' || dirRaw === 'RL' ? 'LR' : 'TD'

  const nodeMap = new Map<string, FlowNode>()
  const edges: FlowEdge[] = []

  const upsertNode = (n: FlowNode) => {
    const prev = nodeMap.get(n.id)
    if (!prev || (prev.label === prev.id && n.label !== n.id) || (prev.shape === 'rect' && n.shape !== 'rect')) {
      nodeMap.set(n.id, n)
    }
  }

  for (const line of lines.slice(1)) {
    if (/^(subgraph|end|style|classDef|class|linkStyle|click)\b/i.test(line)) continue
    const cleanLine = line.replace(/;\s*$/, '')

    // Match: A -->|label| B, A -- label --> B, A --> B, A -.-> B, A ==> B
    const edgeMatch = cleanLine.match(
      /^(.+?)\s*(?:(-->|-.->|==>|--)\s*(?:\|([^|]+)\|)?|(?:--\s+([^->]+?)\s+-->))\s*(.+)$/,
    )
    if (edgeMatch) {
      const leftRaw = edgeMatch[1].trim()
      const arrow = edgeMatch[2] ?? '-->'
      const label = (edgeMatch[3] ?? edgeMatch[4] ?? '').trim() || undefined
      const rightRaw = edgeMatch[5].trim()

      const left = parseNodeToken(leftRaw)
      const right = parseNodeToken(rightRaw)
      if (left && right) {
        upsertNode(left)
        upsertNode(right)
        edges.push({
          from: left.id,
          to: right.id,
          label: label ? cleanLabel(label) : undefined,
          dashed: arrow.includes('.'),
        })
        continue
      }
    }

    const solo = parseNodeToken(cleanLine)
    if (solo) upsertNode(solo)
  }

  if (nodeMap.size === 0) return null
  return { direction, nodes: Array.from(nodeMap.values()), edges }
}

function parseSequence(code: string): ParsedSequence | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'))
  if (!lines.length || !/^sequenceDiagram\b/i.test(lines[0])) return null

  const participants: string[] = []
  const ensure = (name: string) => {
    const clean = name.trim()
    if (clean && !participants.includes(clean)) participants.push(clean)
  }
  const messages: ParsedSequence['messages'] = []

  for (const line of lines.slice(1)) {
    const p = line.match(/^(?:participant|actor)\s+(.+?)(?:\s+as\s+.+)?$/i)
    if (p) {
      ensure(p[1])
      continue
    }
    const m = line.match(/^([^:\->]+?)\s*(->>|-->>|->|-->)\s*([^:]+?)\s*:\s*(.+)$/)
    if (m) {
      const from = m[1].trim()
      const to = m[3].trim()
      ensure(from)
      ensure(to)
      messages.push({ from, to, text: m[4].trim(), dashed: m[2].startsWith('--') })
    }
  }

  if (!participants.length || !messages.length) return null
  return { participants, messages }
}

function parsePie(code: string): ParsedPie | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'))
  if (!lines.length || !/^pie\b/i.test(lines[0])) return null

  let title = ''
  const slices: ParsedPie['slices'] = []
  for (const line of lines.slice(1)) {
    const t = line.match(/^title\s+(.+)$/i)
    if (t) {
      title = t[1].trim()
      continue
    }
    const s = line.match(/^"([^"]+)"\s*:\s*([0-9.]+)/)
    if (s) {
      const val = Number(s[2])
      if (Number.isFinite(val) && val > 0) slices.push({ label: s[1], value: val })
    }
  }
  if (!slices.length) return null
  return { title, slices }
}

function FlowchartSVG({ flow }: { flow: ParsedFlow }) {
  const layout = useMemo(() => {
    const levelMap = new Map<string, number>()
    const indeg = new Map<string, number>()
    for (const n of flow.nodes) {
      levelMap.set(n.id, 0)
      indeg.set(n.id, 0)
    }
    for (const e of flow.edges) {
      if (indeg.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1)
    }
    const queue = flow.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id)
    if (!queue.length) queue.push(flow.nodes[0].id)

    const visited = new Set<string>()
    let guard = 0
    while (queue.length && guard++ < flow.nodes.length * 4) {
      const cur = queue.shift()!
      if (visited.has(cur)) continue
      visited.add(cur)
      const curLvl = levelMap.get(cur) ?? 0
      for (const e of flow.edges) {
        if (e.from !== cur) continue
        if (!visited.has(e.to)) {
          levelMap.set(e.to, Math.max(levelMap.get(e.to) ?? 0, curLvl + 1))
          queue.push(e.to)
        }
      }
    }

    const layers = new Map<number, FlowNode[]>()
    for (const n of flow.nodes) {
      const lvl = levelMap.get(n.id) ?? 0
      const bucket = layers.get(lvl) ?? []
      bucket.push(n)
      layers.set(lvl, bucket)
    }

    const nodeW = 148
    const nodeH = 44
    const gapX = flow.direction === 'LR' ? 68 : 28
    const gapY = flow.direction === 'LR' ? 24 : 54
    const pad = 24

    const layerKeys = Array.from(layers.keys()).sort((a, b) => a - b)
    const maxPerLayer = Math.max(...layerKeys.map((k) => layers.get(k)!.length))
    const pos = new Map<string, { x: number; y: number; w: number; h: number }>()

    for (const lvl of layerKeys) {
      const items = layers.get(lvl)!
      if (flow.direction === 'TD') {
        const totalW = items.length * nodeW + (items.length - 1) * gapX
        const fullW = maxPerLayer * nodeW + (maxPerLayer - 1) * gapX
        const startX = pad + (fullW - totalW) / 2
        const y = pad + lvl * (nodeH + gapY)
        items.forEach((n, idx) => {
          pos.set(n.id, { x: startX + idx * (nodeW + gapX), y, w: nodeW, h: nodeH })
        })
      } else {
        const totalH = items.length * nodeH + (items.length - 1) * gapY
        const fullH = maxPerLayer * nodeH + (maxPerLayer - 1) * gapY
        const startY = pad + (fullH - totalH) / 2
        const x = pad + lvl * (nodeW + gapX)
        items.forEach((n, idx) => {
          pos.set(n.id, { x, y: startY + idx * (nodeH + gapY), w: nodeW, h: nodeH })
        })
      }
    }

    const width =
      flow.direction === 'TD'
        ? pad * 2 + maxPerLayer * nodeW + (maxPerLayer - 1) * gapX
        : pad * 2 + layerKeys.length * nodeW + (layerKeys.length - 1) * gapX
    const height =
      flow.direction === 'TD'
        ? pad * 2 + layerKeys.length * nodeH + (layerKeys.length - 1) * gapY
        : pad * 2 + maxPerLayer * nodeH + (maxPerLayer - 1) * gapY

    return { pos, width: Math.max(width, 220), height: Math.max(height, 100) }
  }, [flow])

  const markerId = 'ada-arrow'

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="h-auto w-full max-w-full"
      role="img"
      aria-label="Diagram"
    >
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#e08a5b" />
        </marker>
      </defs>

      {flow.edges.map((e, i) => {
        const a = layout.pos.get(e.from)
        const b = layout.pos.get(e.to)
        if (!a || !b) return null
        const x1 = flow.direction === 'TD' ? a.x + a.w / 2 : a.x + a.w
        const y1 = flow.direction === 'TD' ? a.y + a.h : a.y + a.h / 2
        const x2 = flow.direction === 'TD' ? b.x + b.w / 2 : b.x
        const y2 = flow.direction === 'TD' ? b.y : b.y + b.h / 2
        const mx = (x1 + x2) / 2
        const my = (y1 + y2) / 2
        const path =
          flow.direction === 'TD'
            ? `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
        return (
          <g key={i}>
            <path
              d={path}
              fill="none"
              stroke="#737373"
              strokeWidth="1.5"
              strokeDasharray={e.dashed ? '4 4' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {e.label && (
              <g>
                <rect
                  x={mx - Math.max(24, e.label.length * 3.4 + 6)}
                  y={my - 9}
                  width={Math.max(48, e.label.length * 6.8 + 12)}
                  height={18}
                  rx="4"
                  fill="#171717"
                  stroke="#404040"
                />
                <text x={mx} y={my + 3.5} textAnchor="middle" fontSize="10" fill="#d4d4d4">
                  {e.label.length > 22 ? `${e.label.slice(0, 21)}…` : e.label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {flow.nodes.map((n) => {
        const p = layout.pos.get(n.id)
        if (!p) return null
        const cx = p.x + p.w / 2
        const cy = p.y + p.h / 2
        const display = n.label.length > 24 ? `${n.label.slice(0, 22)}…` : n.label
        return (
          <g key={n.id}>
            {n.shape === 'diamond' ? (
              <polygon
                points={`${cx},${p.y - 4} ${p.x + p.w + 4},${cy} ${cx},${p.y + p.h + 4} ${p.x - 4},${cy}`}
                fill="#262626"
                stroke="#e08a5b"
                strokeWidth="1.4"
              />
            ) : (
              <rect
                x={p.x}
                y={p.y}
                width={p.w}
                height={p.h}
                rx={n.shape === 'stadium' ? p.h / 2 : n.shape === 'round' ? 12 : 6}
                fill="#262626"
                stroke={n.shape === 'db' ? '#a78bfa' : '#525252'}
                strokeWidth="1.4"
              />
            )}
            <text x={cx} y={cy + 4} textAnchor="middle" fontSize="11.5" fontWeight="500" fill="#f5f5f5">
              {display}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function SequenceSVG({ seq }: { seq: ParsedSequence }) {
  const colW = 140
  const rowH = 44
  const padX = 28
  const headY = 20
  const width = Math.max(320, padX * 2 + (seq.participants.length - 1) * colW + 100)
  const height = 86 + seq.messages.length * rowH

  const xOf = (name: string) => {
    const idx = seq.participants.indexOf(name)
    return padX + 50 + idx * colW
  }

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full max-w-full" role="img" aria-label="Sequence Diagram">
      <defs>
        <marker id="ada-seq-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#e08a5b" />
        </marker>
      </defs>
      {seq.participants.map((p) => {
        const x = xOf(p)
        return (
          <g key={p}>
            <line x1={x} y1={headY + 30} x2={x} y2={height - 16} stroke="#404040" strokeDasharray="4 4" />
            <rect x={x - 52} y={headY} width="104" height="30" rx="6" fill="#262626" stroke="#525252" />
            <text x={x} y={headY + 19} textAnchor="middle" fontSize="11" fontWeight="500" fill="#f5f5f5">
              {p.length > 14 ? `${p.slice(0, 12)}…` : p}
            </text>
          </g>
        )
      })}
      {seq.messages.map((m, i) => {
        const x1 = xOf(m.from)
        const x2 = xOf(m.to)
        const y = headY + 62 + i * rowH
        const mx = (x1 + x2) / 2
        return (
          <g key={i}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke="#a3a3a3"
              strokeWidth="1.4"
              strokeDasharray={m.dashed ? '4 3' : undefined}
              markerEnd="url(#ada-seq-arrow)"
            />
            <text x={mx} y={y - 7} textAnchor="middle" fontSize="10.5" fill="#e5e5e5">
              {m.text.length > 36 ? `${m.text.slice(0, 34)}…` : m.text}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

const PIE_COLORS = ['#e08a5b', '#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#2dd4bf', '#fb7185']

function PieSVG({ pie }: { pie: ParsedPie }) {
  const total = pie.slices.reduce((sum, s) => sum + s.value, 0)
  const cx = 80
  const cy = 80
  const r = 64

  const arcs = useMemo(() => {
    const cumulative = pie.slices.reduce<number[]>((arr, s) => {
      const prev = arr.length ? arr[arr.length - 1] : 0
      arr.push(prev + s.value)
      return arr
    }, [])
    return pie.slices.map((s, i) => {
      const startVal = i === 0 ? 0 : cumulative[i - 1]
      const endVal = cumulative[i]
      const startAngle = (startVal / total) * Math.PI * 2 - Math.PI / 2
      const endAngle = (endVal / total) * Math.PI * 2 - Math.PI / 2
      const x1 = cx + r * Math.cos(startAngle)
      const y1 = cy + r * Math.sin(startAngle)
      const x2 = cx + r * Math.cos(endAngle)
      const y2 = cy + r * Math.sin(endAngle)
      const large = endAngle - startAngle > Math.PI ? 1 : 0
      return {
        ...s,
        color: PIE_COLORS[i % PIE_COLORS.length],
        pct: ((s.value / total) * 100).toFixed(1),
        d: `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`,
      }
    })
  }, [pie.slices, total])

  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row">
      <svg viewBox="0 0 160 160" className="h-36 w-36 shrink-0" role="img" aria-label={pie.title || 'Pie Chart'}>
        {arcs.map((a, i) => (
          <path key={i} d={a.d} fill={a.color} stroke="#171717" strokeWidth="1.5" />
        ))}
      </svg>
      <div className="flex flex-col gap-1.5 text-xs">
        {pie.title && <p className="mb-1 font-medium text-neutral-200">{pie.title}</p>}
        {arcs.map((a, i) => (
          <div key={i} className="flex items-center gap-2 text-neutral-300">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: a.color }} />
            <span>{a.label}</span>
            <span className="text-neutral-500">({a.pct}%)</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function MermaidDiagram({ code }: { code: string }) {
  const [showRaw, setShowRaw] = useState(false)
  const [copied, setCopied] = useState(false)

  const parsed = useMemo(() => {
    const flow = parseFlowchart(code)
    if (flow) return { kind: 'flow' as const, data: flow }
    const seq = parseSequence(code)
    if (seq) return { kind: 'seq' as const, data: seq }
    const pie = parsePie(code)
    if (pie) return { kind: 'pie' as const, data: pie }
    return null
  }, [code])

  function handleCopy() {
    navigator.clipboard?.writeText(code).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-neutral-700/80 bg-neutral-900/90">
      <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-1.5 text-[11px] text-neutral-400">
        <span className="font-medium uppercase tracking-wide text-accent/90">Diagram</span>
        <div className="flex items-center gap-2">
          {parsed && (
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="rounded px-1.5 py-0.5 transition hover:bg-neutral-800 hover:text-neutral-200"
            >
              {showRaw ? 'View diagram' : 'Source'}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="rounded px-1.5 py-0.5 transition hover:bg-neutral-800 hover:text-neutral-200"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {!parsed || showRaw ? (
        <pre className="overflow-x-auto p-3 text-xs text-neutral-300">
          <code>{code}</code>
        </pre>
      ) : (
        <div className="overflow-x-auto p-3">
          {parsed.kind === 'flow' && <FlowchartSVG flow={parsed.data} />}
          {parsed.kind === 'seq' && <SequenceSVG seq={parsed.data} />}
          {parsed.kind === 'pie' && <PieSVG pie={parsed.data} />}
        </div>
      )}
    </div>
  )
}
