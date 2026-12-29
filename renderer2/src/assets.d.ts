// Asset URL imports handled by Vite (used to bundle the JASSUB worker and libass WebAssembly locally).
declare module '*?url' { const url: string; export default url }
declare module '*?worker&url' { const url: string; export default url }
declare module '*.png' { const url: string; export default url }
declare module '*.m4a' { const url: string; export default url }
// Vite's import.meta.glob, for bundled asset folders (the Xport demo clips).
interface ImportMeta { glob<T = unknown>(pattern: string, opts?: { eager?: boolean; query?: string; import?: string }): Record<string, T> }
