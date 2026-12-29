// Lyric videos: one page to turn a song into a video of its words. See components/LyricStudio.tsx.
import React from 'react'
import { LyricStudio } from '../components/LyricStudio'
import { PageHeader } from '../components/ui'

export default function Lyrics() {
  return (
    <div className="page" data-lyrics-page>
      <div className="page-inner !pb-0" data-width="wide">
        <LyricStudio header={<PageHeader title="Lyric videos" sub="Pick a song, pick a template, make the video." />} />
      </div>
    </div>
  )
}
