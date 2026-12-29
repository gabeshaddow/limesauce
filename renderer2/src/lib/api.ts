// Typed bridge to the Electron preload API (window.cc)
// Types and bridge members live per feature in ./api/*.ts; this file composes CCApi and re-exports everything,
// so importers keep using './api' unchanged.

import type { SystemBridge } from './api/system.ts'
import type { ModelsBridge } from './api/models.ts'
import type { StudioBridge } from './api/studio.ts'
import type { MusicBridge } from './api/music.ts'
import type { ObsidianBridge } from './api/obsidian.ts'
import type { BrainBridge } from './api/brain.ts'
import type { YoutubeBridge } from './api/youtube.ts'
import type { MediaBridge } from './api/media.ts'
import type { VideoTuneBridge } from './api/videoTune.ts'
import type { UpscalerBridge } from './api/upscaler.ts'
import type { EditorBridge } from './api/editor.ts'
import type { AutomationsBridge } from './api/automations.ts'
import type { DownloadsBridge } from './api/downloads.ts'
import type { ClipsBridge } from './api/clips.ts'
import type { EasyVideoBridge } from './api/easyVideo.ts'

export * from './api/system.ts'
export * from './api/models.ts'
export * from './api/studio.ts'
export * from './api/music.ts'
export * from './api/obsidian.ts'
export * from './api/brain.ts'
export * from './api/youtube.ts'
export * from './api/media.ts'
export * from './api/videoTune.ts'
export * from './api/upscaler.ts'
export * from './api/editor.ts'
export * from './api/automations.ts'
export * from './api/downloads.ts'
export * from './api/clips.ts'
export * from './api/easyVideo.ts'
export * from './api/format.ts'

export interface CCApi extends
  SystemBridge,
  ModelsBridge,
  StudioBridge,
  MusicBridge,
  ObsidianBridge,
  BrainBridge,
  YoutubeBridge,
  MediaBridge,
  VideoTuneBridge,
  UpscalerBridge,
  EditorBridge,
  AutomationsBridge,
  DownloadsBridge,
  ClipsBridge,
  EasyVideoBridge {}

declare global {
  interface Window {
    cc?: Partial<CCApi>
  }
}

export const cc = (): CCApi => (window.cc as CCApi) || ({} as CCApi)
