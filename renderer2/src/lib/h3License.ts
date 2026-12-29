// FreeVideo runs MiniMax H3, which comes under MiniMax's own license, not LimeSauce's.
// The license asks that people using it are told its terms and agree to them, and that products
// name "MiniMax H3" clearly. The full text stays on Hugging Face; this is a plain summary.
// Acceptance is saved per PC and tied to the license date, so a new license version asks again.

export const H3_LICENSE_NAME = 'MiniMax H3 Community License Agreement'
export const H3_LICENSE_VERSION = '2026-08-02'
export const H3_LICENSE_URL = 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE'
export const H3_MODEL_URL = 'https://huggingface.co/MiniMaxAI/MiniMax-H3'
const KEY = 'ls.h3License'

export const H3_LICENSE_SUMMARY: string[] = [
  'The videos are made by a program called MiniMax H3. A company named MiniMax made it, not LimeSauce.',
  'Where you live matters. The rules do not cover the European Union, the United Kingdom, South Korea or the United States. If you live there, you have to ask MiniMax first.',
  'In other places you may make money with your videos. A company that earns more than 20 million US dollars a year has to ask MiniMax in writing first.',
  'Never use it for war, for lies about elections, or for anything that hurts children. The full rules list more.',
]

/** True when the saved record accepts this license version. Bad or old records are not accepted. */
export function parseAccepted(raw: string | null | undefined): boolean {
  try { const r = JSON.parse(String(raw || '')); return !!r && r.version === H3_LICENSE_VERSION && typeof r.at === 'string' } catch { return false }
}

export function readAccepted(): boolean {
  try { return parseAccepted(localStorage.getItem(KEY)) } catch { return false }
}

export function writeAccepted(at = new Date().toISOString()) {
  try { localStorage.setItem(KEY, JSON.stringify({ version: H3_LICENSE_VERSION, at })) } catch { /* private mode */ }
}
