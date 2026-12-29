// Pure helpers for the Brain chat (no React, no bridge) so they run under node --test.

/** Filled in by the main process with the person's own folder (vault-layout.cjs). */
export const BRAIN_FOLDER = '{brain}'

/** Note names cited as [[Note]] or [[Note|alias]] in an answer, in first-seen order. */
export function citedNotes(text: string): string[] {
  const out: string[] = []
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text || ''))) {
    const name = m[1].trim()
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** Map a cited note name to a vault path from the context pack (by file name), when known. */
/** Studio IQ sections an answer cites as [Studio IQ: Section] (Coach mode), in order, without repeats. */
export function citedStudioIq(text: string): string[] {
  const out: string[] = []
  const re = /\[Studio IQ:\s*([^\]]+?)\s*\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text || ''))) { const name = m[1].trim(); if (name && !out.includes(name)) out.push(name) }
  return out
}

/** Context-pack paths that are Studio IQ sections, not vault notes ('Studio IQ: Niche outliers'). */
export const isStudioIqPath = (p: string): boolean => /^Studio IQ\b/.test(p || '')

export function pathForNote(name: string, sources: string[]): string | null {
  const want = name.toLowerCase().replace(/\.md$/, '')
  for (const s of sources || []) {
    const base = s.split('/').pop()!.replace(/\.md$/, '').toLowerCase()
    if (base === want || s.toLowerCase().replace(/\.md$/, '') === want) return s
  }
  return null
}

function pad(n: number): string { return String(n).padStart(2, '0') }

/** 'YYYY-MM-DD HHmm Mode - first words of the question', safe as a note title. */
export function saveTitle(question: string, modeLabel: string, now: Date = new Date()): string {
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`
  const words = (question || '').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ')
  return `${stamp} ${modeLabel}${words ? ' - ' + words : ''}`.slice(0, 120).trim()
}

/** Body for cc:obsidian:create: question, answer, provider, context and a Related line of cited notes. */
export function saveBody(opts: { question: string; answer: string; mode: string; modeLabel: string; provider: string; providerModel?: string; sources: string[]; now?: Date }) {
  const cited = citedNotes(opts.answer)
  const related = cited.length ? cited : (opts.sources || []).slice(0, 8).map(s => s.split('/').pop()!.replace(/\.md$/, ''))
  const content = [
    `Mode: ${opts.modeLabel}. Answered by ${opts.provider}${opts.providerModel ? ' (' + opts.providerModel + ')' : ''}. Saved from LimeSauce Brain chat.`,
    '',
    '## Question',
    '',
    opts.question.trim(),
    '',
    '## Answer',
    '',
    opts.answer.trim(),
    '',
    '## Context used',
    '',
    ...(opts.sources || []).map(s => `- ${s}`),
    '',
    'Related: ' + (related.length ? related.map(n => `[[${n}]]`).join(' · ') : 'none'),
    '',
  ].join('\n')
  return { folder: BRAIN_FOLDER, title: saveTitle(opts.question, opts.modeLabel, opts.now), content, tags: ['brain', opts.mode] }
}

/** Which answer carries the conversation forward (for the next turn's history). */
export function primaryAnswer<T extends { provider: string; ok: boolean; content?: string }>(answers: T[], preferred: string): T | undefined {
  return answers.find(a => a.ok && a.provider === preferred) || answers.find(a => a.ok)
}
