// 'Send to' for prompts from the enhancer and the library. Studio gets its prompt
// store filled directly; other pages read a handoff when they open.
import { requestHandoff } from './handoff'
import { looksLikeVideo } from './chatActions'
import { wordsOf } from '../figgsfield/core/drafts'

export type SendTarget = 'studio' | 'music' | 'agents' | 'brain'
export const SEND_LABEL: Record<SendTarget, string> = {
  studio: 'Figgsfield', music: 'Music', agents: 'Agents', brain: 'Brain chat',
}

/** Returns a plain-language note of what happened. */
export function sendPrompt(to: SendTarget, text: string, opts: { targetId?: string; onOpenPlace?: (rail: string) => void; onAskChat?: (text: string) => void }): string {
  const open = opts.onOpenPlace
  switch (to) {
    case 'studio': {
      const video = (opts.targetId || '').startsWith('video') || (!opts.targetId && looksLikeVideo(text))
      wordsOf(video ? 'video' : 'image').getState().write(text)
      open?.('studio')
      return `Figgsfield ${video ? 'video' : 'image'} prompt filled in${open ? '' : '. Open Figgsfield to use it'}.`
    }
    case 'music':
      requestHandoff({ to: 'music', text }); open?.('music')
      return 'Music style filled in.'
    case 'agents':
      requestHandoff({ to: 'agents', text }); open?.('fleet')
      return 'Agents job box filled in. Pick an agent and press Send.'
    case 'brain':
      if (opts.onAskChat) { opts.onAskChat(text); return 'Sent to the chat.' }
      requestHandoff({ to: 'brain', text }); open?.('memory')
      return 'Sent to Brain chat.'
  }
}
