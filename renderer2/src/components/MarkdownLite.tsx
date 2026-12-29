// Minimal markdown rendering with no dependency and no innerHTML: headings,
// bullet and numbered lists, fenced code, bold, inline code, links shown as
// text. Enough for Hermes cron run output and Idea Engine notes. Anything it
// does not understand stays visible as plain text.
import React from 'react'

function inline(text: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\[([^\]]+)\]\(([^)]+)\))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    if (tok.startsWith('**')) out.push(<strong key={`${key}-${i++}`}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={`${key}-${i++}`} className="px-1 rounded bg-elevated text-[0.92em]">{tok.slice(1, -1)}</code>)
    else if (tok.startsWith('[[')) out.push(<span key={`${key}-${i++}`} className="text-accent">{tok.slice(2, -2).split('|')[0]}</span>)
    else out.push(<span key={`${key}-${i++}`} className="underline decoration-dotted" title={m[3]}>{m[2]}</span>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function MarkdownLite({ text, className }: { text: string; className?: string }) {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*(`{3,}|~{3,})/.test(lines[i]!)) buf.push(lines[i]!), i++
      i++
      blocks.push(<pre key={k++} className="rounded-lg bg-elevated border border-line px-3 py-2 text-caption overflow-x-auto whitespace-pre-wrap">{buf.join('\n')}</pre>)
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      const level = h[1]!.length
      const cls = level === 1 ? 'text-section font-semibold mt-3' : level === 2 ? 'text-body font-semibold mt-3 text-ink' : 'text-body font-semibold mt-2 text-dim'
      blocks.push(<div key={k++} className={cls}>{inline(h[2]!, `h${k}`)}</div>)
      i++
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const items: { text: string; ordered: boolean }[] = []
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]!)!
        let t = m[2]!
        i++
        // continuation lines (indented) belong to the item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)) { t += ' ' + lines[i]!.trim(); i++ }
        items.push({ text: t, ordered: /^\d/.test(m[1]!) })
      }
      const ordered = items[0]!.ordered
      const Tag = ordered ? 'ol' : 'ul'
      blocks.push(<Tag key={k++} className={`${ordered ? 'list-decimal' : 'list-disc'} pl-6 space-y-1`}>{items.map((it, j) => <li key={j}>{inline(it.text, `li${k}-${j}`)}</li>)}</Tag>)
      continue
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(<hr key={k++} className="border-line my-2" />); i++; continue }
    if (/^\|/.test(line)) {
      const rows: string[][] = []
      while (i < lines.length && /^\|/.test(lines[i]!)) {
        const cells = lines[i]!.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
        if (!cells.every(c => /^:?-{2,}:?$/.test(c))) rows.push(cells)
        i++
      }
      blocks.push(
        <div key={k++} className="overflow-x-auto"><table className="text-caption border-collapse">
          <tbody>{rows.map((r, ri) => <tr key={ri} className={ri === 0 ? 'text-dim font-semibold' : 'border-t border-line'}>{r.map((c, ci) => <td key={ci} className="px-2 py-1 align-top">{inline(c, `td${k}-${ri}-${ci}`)}</td>)}</tr>)}</tbody>
        </table></div>,
      )
      continue
    }
    if (!line.trim()) { i++; continue }
    const buf: string[] = [line]
    i++
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|\s*([-*+]|\d+[.)])\s|\s*`{3,}|\||\s*-{3,}\s*$)/.test(lines[i]!)) buf.push(lines[i]!), i++
    blocks.push(<p key={k++} className="leading-relaxed">{inline(buf.join(' '), `p${k}`)}</p>)
  }
  return <div className={`text-body text-ink space-y-2 break-words ${className || ''}`}>{blocks}</div>
}

export default MarkdownLite
