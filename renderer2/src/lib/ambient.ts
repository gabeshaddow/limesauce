// Procedural WebAudio ambience for the Runeforge theme: rain, fireplace, UI blips.
// 100% generated in code (noise buffers + filters + oscillators) — no downloaded assets.
// Every channel is OFF by default and the engine is a no-op until a user enables one.

export type AmbientChannel = 'rain' | 'fire'

interface ChannelNodes {
  gain: GainNode
  stop: () => void
}

const supportsAudio = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).AudioContext || (window as any).webkitAudioContext)

class AmbientEngine {
  private ctx: AudioContext | null = null
  private nodes: { rain?: ChannelNodes; fire?: ChannelNodes } = {}
  private crackleTimer: ReturnType<typeof setInterval> | null = null
  private uiOn = false

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext
      const c = new Ctor()
      this.ctx = c
      return c
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    return this.ctx
  }

  private noiseBuffer(seconds: number, brown = false): AudioBuffer {
    const ctx = this.ensureCtx()
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds))
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const d = buf.getChannelData(0)
    let last = 0
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1
      if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5 } else d[i] = w
    }
    return buf
  }

  private startChannel(ch: AmbientChannel) {
    if (!supportsAudio() || this.nodes[ch]) return
    const ctx = this.ensureCtx()
    const t = ctx.currentTime
    const gain = ctx.createGain()
    gain.gain.value = 0
    gain.connect(ctx.destination)
    const src = ctx.createBufferSource()
    let stop = () => { try { src.stop() } catch {} try { src.disconnect() } catch {} }
    if (ch === 'rain') {
      src.buffer = this.noiseBuffer(2.5)
      src.loop = true
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 0.6
      src.connect(hp); hp.connect(lp); lp.connect(gain)
      src.start()
      gain.gain.setTargetAtTime(0.055, t, 0.8)
    } else {
      src.buffer = this.noiseBuffer(3, true)
      src.loop = true
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.Q.value = 0.4
      src.connect(lp); lp.connect(gain)
      src.start()
      gain.gain.setTargetAtTime(0.16, t, 0.8)
      this.crackleTimer = setInterval(() => {
        if (!this.ctx) return
        const c = this.ctx
        const now = c.currentTime
        const burst = c.createBufferSource()
        burst.buffer = this.noiseBuffer(0.05)
        const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1600 + Math.random() * 3200; bp.Q.value = 2.5
        const g = c.createGain()
        const peak = 0.02 + Math.random() * 0.05
        g.gain.setValueAtTime(peak, now)
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.04 + Math.random() * 0.05)
        burst.connect(bp); bp.connect(g); g.connect(c.destination)
        burst.start(now); burst.stop(now + 0.12)
        setTimeout(() => { try { burst.disconnect(); g.disconnect(); bp.disconnect() } catch {} }, 300)
      }, 140)
    }
    this.nodes[ch] = { gain, stop }
  }

  private stopChannel(ch: AmbientChannel) {
    const n = this.nodes[ch]
    if (n && this.ctx) {
      const t = this.ctx.currentTime
      try { n.gain.gain.cancelScheduledValues(t); n.gain.gain.setTargetAtTime(0, t, 0.15) } catch {}
      const stop = n.stop
      setTimeout(() => stop(), 600)
    }
    delete this.nodes[ch]
    if (ch === 'fire' && this.crackleTimer) { clearInterval(this.crackleTimer); this.crackleTimer = null }
  }

  setRain(on: boolean) { if (!supportsAudio()) return; if (on) this.startChannel('rain'); else this.stopChannel('rain') }
  setFire(on: boolean) { if (!supportsAudio()) return; if (on) this.startChannel('fire'); else this.stopChannel('fire') }
  setUi(on: boolean) { this.uiOn = on }

  /** Short UI blip — only when UI sound is enabled. */
  blip(kind: 'on' | 'off' | 'tick' | 'pop' = 'tick') {
    if (!this.uiOn || !supportsAudio()) return
    try {
      const ctx = this.ensureCtx()
      const now = ctx.currentTime
      const osc = ctx.createOscillator()
      const g = ctx.createGain()
      osc.type = 'sine'
      if (kind === 'pop') { this.pop(ctx, now); return }
      const f = kind === 'on' ? 660 : kind === 'off' ? 440 : 520
      osc.frequency.setValueAtTime(f, now)
      osc.frequency.exponentialRampToValueAtTime(f * (kind === 'on' ? 1.25 : 0.8), now + 0.07)
      g.gain.setValueAtTime(0.035, now)
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09)
      osc.connect(g); g.connect(ctx.destination)
      osc.start(now); osc.stop(now + 0.1)
      setTimeout(() => { try { osc.disconnect(); g.disconnect() } catch {} }, 200)
    } catch { /* audio not ready */ }
  }

  /** The download-complete pop: two quick rising notes, quiet. */
  private pop(ctx: AudioContext, now: number) {
    for (const [i, f] of [[0, 740], [1, 1110]] as const) {
      const t = now + i * 0.06
      const osc = ctx.createOscillator(); const g = ctx.createGain()
      osc.type = 'triangle'; osc.frequency.setValueAtTime(f, t)
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12)
      osc.connect(g); g.connect(ctx.destination); osc.start(t); osc.stop(t + 0.13)
      setTimeout(() => { try { osc.disconnect(); g.disconnect() } catch {} }, 400)
    }
  }

  allOff() {
    this.stopChannel('rain')
    this.stopChannel('fire')
    this.uiOn = false
  }

  dispose() {
    this.allOff()
    if (this.ctx) { try { void this.ctx.close() } catch {} this.ctx = null }
  }
}

export const ambient = new AmbientEngine()
