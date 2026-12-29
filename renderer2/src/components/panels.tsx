import React, { useCallback, useState } from 'react'
import { usePoll } from '../lib/visibility'
import { StatusDot } from './ui'
import { cc, MissionData, AppStatus, LlmStatus, HealthStatus, IntegrationRecord } from '../lib/api'

// ---------------- System health bar (top bar, always visible) ----------------
// The one-glance "is my computer doing good?" answer. Deliberately loud and
// plain-English — a colored state, a word, and a load bar — so a first-timer
// knows at a glance whether the machine is doing good. The full breakdown
// (per-resource readings + explanations) lives on Control > Health; hovering
// this bar shows the full verdict sentence.
export function HealthPill() {
  const [h, setH] = useState<HealthStatus | null>(null)
  const load = useCallback(() => {
    const fn = cc().healthStatus
    if (!fn) return
    fn().then(r => setH(r)).catch(() => {})
  }, [])
  usePoll(load, 5000) // system-health caches 15 s; paused when hidden

  const v = h?.verdict
  const dot = !h ? 'idle' : v === 'good' ? 'ok' : v === 'busy' ? 'warn' : v === 'strained' ? 'bad' : 'idle'
  const word = !h ? 'Checking' : v === 'good' ? 'Good' : v === 'busy' ? 'Busy' : v === 'strained' ? 'Strained' : 'Unknown'
  // Severity-tinted chrome so the state is readable before the word even is.
  const shell = dot === 'ok' ? 'border-ok/40 bg-ok/10'
    : dot === 'warn' ? 'border-warn/40 bg-warn/10'
    : dot === 'bad' ? 'border-bad/40 bg-bad/10'
    : 'border-line bg-surface/60'
  const wordCls = dot === 'ok' ? 'text-ok' : dot === 'warn' ? 'text-warn' : dot === 'bad' ? 'text-bad' : 'text-faint'
  const fillCls = dot === 'ok' ? 'bg-ok' : dot === 'warn' ? 'bg-warn' : dot === 'bad' ? 'bg-bad' : 'bg-faint'
  const loadPct = h?.systemLoad
  const barW = Math.min(100, Math.max(0, loadPct ?? 0))

  return (
    <div
      className={`flex items-center gap-2 pl-2 pr-3 h-8 rounded-full border ${shell} transition-colors`}
      title={h?.verdictText || 'Checking your computer…'}
      aria-label={h?.verdictText || 'Checking system health'}
      role="status"
    >
      <StatusDot state={dot} />
      <span className={`text-caption font-semibold leading-none ${wordCls}`}>{word}</span>
      <span className="flex items-center gap-2" aria-hidden>
        <span className="w-14 h-1.5 rounded-full bg-black/25 overflow-hidden">
          <span className={`block h-full rounded-full transition-all duration-500 ${fillCls}`} style={{ width: `${loadPct != null ? barW : 0}%` }} />
        </span>
        {loadPct != null && <span className="text-caption text-faint tabular-nums">{loadPct}%</span>}
      </span>
    </div>
  )
}

// ---------------- Status strip (top bar right side) ----------------
// Phase 4: the pills read cc:integrations:status (same records as the
// Integrations view) so there is one source of truth. The older per-pill
// sources stay as a fallback until the app restarts with the new bridge.
function pillState(s?: IntegrationRecord['status']): 'ok' | 'warn' | 'bad' | 'idle' {
  if (s === 'connected') return 'ok'
  if (s === 'needs_auth') return 'warn'
  if (s === 'error') return 'bad'
  if (s === 'disconnected') return 'bad'
  return 'idle'
}
export function StatusStrip({ data, llm, apps, integrations, onOpenIntegrations }: {
  data: MissionData | null; llm?: LlmStatus; apps?: AppStatus[]; integrations?: IntegrationRecord[] | null; onOpenIntegrations?: () => void
}) {
  const rec = (id: string) => integrations?.find(r => r.id === id)
  const discordRec = rec('discord'), llamaRec = rec('llama')
  const discord = data?.accounts?.find(a => a.name === 'discord')
  const llamaModel = (llamaRec?.evidence.match(/model ([^,]+)/) || [])[1]
  const setUp = (r: IntegrationRecord) => r.status === 'connected' || r.configComplete
  const items: { label: string; state: 'ok' | 'warn' | 'bad' | 'idle'; text: string; title?: string; /** Only what this person set up. */ show: boolean }[] = [
    discordRec
      ? { show: setUp(discordRec), label: 'Discord', state: pillState(discordRec.status), text: discordRec.status === 'connected' ? 'gateway live' : discordRec.statusText || discordRec.status.replace('_', ' '), title: discordRec.error || discordRec.evidence }
      : { show: !!discord?.connected, label: 'Discord', state: discord ? (discord.connected ? 'ok' : 'bad') : 'idle', text: discord ? (discord.connected ? 'gateway live' : 'offline') : 'not checked' },
    llamaRec
      ? { show: setUp(llamaRec), label: 'Chat model', state: pillState(llamaRec.status), text: llamaRec.status === 'connected' ? (llamaModel || llm?.id || 'online') : llamaRec.status.replace('_', ' '), title: llamaRec.error || llamaRec.evidence }
      : { show: !!llm?.ok, label: 'Chat model', state: llm?.ok ? 'ok' : 'bad', text: llm?.ok ? (llm.id || 'online') : 'offline' },
  ]
  const Wrap: React.ElementType = onOpenIntegrations ? 'button' : 'div'
  return (
    <div className="flex flex-wrap items-center gap-2">
      <HealthPill />
      {items.filter(it => it.show).map(it => (
        <Wrap
          key={it.label}
          className="flex items-center gap-2 px-3 h-7 rounded-full border border-line bg-surface/60 hover:border-line-strong transition-colors"
          title={it.title || `${it.label}: ${it.text}`}
          onClick={onOpenIntegrations}
          aria-label={`${it.label} ${it.text}. Open Integrations`}
        >
          <StatusDot state={it.state} />
          <span className="text-caption font-semibold text-dim tracking-wide">{it.label}</span>
          <span className="text-caption text-faint max-w-[110px] truncate">{it.text}</span>
        </Wrap>
      ))}
    </div>
  )
}
