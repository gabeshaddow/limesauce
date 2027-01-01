// Report a problem: opens the form on GitHub with the version filled in. Nothing is sent: the person reads it and sends it.
import maker from '../../../config/maker.json' with { type: 'json' }

export function reportUrl(version = '', error = ''): string {
  const q = new URLSearchParams({ template: 'problem.yml' })
  if (version) q.set('version', version)
  // Folder names can hold the person's own name, so they are left out.
  const clean = error.replace(/(?:file:\/+)?[A-Za-z]:[\\/][^\s'")]*/g, '(folder)').slice(0, 600)
  if (clean) q.set('more', clean)
  return `${maker.starUrl}/issues/new?${q}`
}
export const releasesUrl = `${maker.starUrl}/releases`
