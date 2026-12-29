// The one call to the Schedule post engine (post-ipc.cjs), shared by the Post page, the upload card and Thumbnail maker.
import { cc } from './api'
import type { PostOp } from './post'

export type Reply = { ok: boolean; locked?: boolean; error?: string; [k: string]: unknown }
export function post<T = Reply>(op: PostOp, ...args: unknown[]): Promise<T> {
  const api = cc() as unknown as { post?: (op: string, ...a: unknown[]) => Promise<T> }
  return api.post ? api.post(op, ...args) : Promise.resolve({ ok: false, error: 'Schedule post loads after LimeSauce restarts.' } as unknown as T)
}
