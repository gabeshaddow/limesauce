// Clips: long video in, short clips out. The page is the Clipper (components/Clipper.tsx); clips made by the older
// link maker are listed under it, to play and send on only.
import React from 'react'
import { Clipper } from '../components/Clipper'
import { OldClips } from '../components/OldClips'

export function Clips(_props: { onNavigate?: (railId: string) => void }) {
  return (
    <div className="@container space-y-6" data-clips-page>
      <Clipper />
      <OldClips />
    </div>
  )
}
