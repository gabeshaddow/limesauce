import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { initMedia } from './lib/mediaUrl'
import { initSpotlight } from './lib/spotlight'
import { installModalKeys } from './lib/modalKeys'

// Saved media URLs carry the media-server port of the launch that made them:
// learn the live port, migrate saved records, repair any stale <img>/<video>.
void initMedia()
initSpotlight()
installModalKeys()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
