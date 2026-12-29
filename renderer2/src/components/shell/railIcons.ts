import { type LucideIcon, Home, Sparkles, Clapperboard, Layers, Database, Brain, Radar, Gauge, FolderKanban, Scissors, Flame, Music2, FileVideo, Bot, Clock3, Wrench, Plug, Send, SquareSplitHorizontal, Maximize2, Type, Images, Package } from 'lucide-react'

/** One icon per rail entry and task id (palette rows reuse them). */
export const RAIL_ICONS: Record<string, LucideIcon> = {
  home: Home, create: Sparkles, higgsfield: Clapperboard, library: Layers, models: Database, knowledge: Brain,
  youtube: Radar, control: Gauge, projects: FolderKanban,
  studio: Clapperboard, clips: Scissors, music: Music2,
  fleet: Bot, automations: Clock3, memory: Brain, tools: Wrench, integrations: Plug, studioiq: Radar, post: Send,
  editor: SquareSplitHorizontal, upscale: Maximize2, lyrics: Type, broll: Clapperboard, outputs: Images, kits: Package,
}
