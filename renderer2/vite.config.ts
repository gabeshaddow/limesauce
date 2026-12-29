import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  // GPL-3.0 code that JASSUB asks for and Electron does not need: an empty file goes in instead.
  // scripts/collect-licences.cjs leaves it out of the licence file because of this line.
  resolve: { alias: [{ find: /^rvfc-polyfill$/, replacement: fileURLToPath(new URL('./src/lib/noVideoFramePolyfill.ts', import.meta.url)) }] },
  // JASSUB starts its worker as an ES module (type: 'module'), so bundle workers as ES modules.
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    // Other assets keep the old 100 KB inline limit; fonts always ship as files
    // (inlining every subset as base64 made the CSS 300 KB). Audio clips too: the CSP blocks data: media.
    assetsInlineLimit: (file: string, content: Buffer) => (/\.(woff2?|m4a)$/.test(file) ? false : content.length < 100000),
  },
})
