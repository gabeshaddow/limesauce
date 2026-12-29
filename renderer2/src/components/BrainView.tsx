import { useCallback, useEffect, useRef, useState } from 'react'
import { Brain, Crosshair, Loader2, Maximize2, RefreshCw, RotateCcw, Search } from 'lucide-react'
import * as THREE from 'three'
import { TrackballControls } from 'three/addons/controls/TrackballControls.js'
import { memoryGraph, type MemoryGraphData } from '../lib/memory'

interface Props { onOpenNote: (rel: string) => void }
const PALETTE = ['#38bdf8', '#fbbf24', '#a78bfa', '#34d399', '#f472b6', '#fb923c', '#facc15', '#4ade80', '#f87171', '#22d3ee', '#c084fc', '#60a5fa']
function folderColor(folder: string) {
  let h = 0
  for (const char of folder || '(root)') h = (h * 31 + char.charCodeAt(0)) >>> 0
  return new THREE.Color(PALETTE[h % PALETTE.length])
}
interface SceneController {
  fit: () => void
  reset: () => void
  focus: (id: string) => void
  highlight: (id: string | null, query: string) => void
}

// Real XYZ force layout and perspective WebGL geometry. Trackball has no pole
// clamp: the camera can orbit upside down, pass either pole, and roll freely.
function mountGraph(host: HTMLDivElement, data: MemoryGraphData, onSelect: (id: string | null) => void, onHover: (index: number | null) => void): { controller: SceneController; dispose: () => void } {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(48, 1, 0.5, 30000)
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  const canvas = renderer.domElement
  canvas.className = 'absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-accent'
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', '3D vault graph. Drag to orbit, right-drag or Shift-drag to pan, scroll to zoom. Arrow keys orbit, WASD pan, Q/E roll, plus/minus zoom, R reset. Select notes with search or click.')
  canvas.dataset.graphDimension = '3'
  canvas.style.touchAction = 'none'
  host.appendChild(canvas)
  const controls = new TrackballControls(camera, canvas)
  controls.rotateSpeed = 2.3; controls.panSpeed = 0.7; controls.zoomSpeed = 1.15
  controls.staticMoving = true; controls.minDistance = 12; controls.maxDistance = 18000
  controls.keys = ['', '', ''] // Disable document-wide A/S/D mode shortcuts.
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }
  const index = new Map(data.nodes.map((n, i) => [n.id, i]))
  const edges = data.edges.flatMap(e => { const a = index.get(e.from), b = index.get(e.to); return a === undefined || b === undefined ? [] : [{ a, b }] })
  const neighbors = new Map<string, Set<number>>(data.nodes.map(n => [n.id, new Set<number>()]))
  edges.forEach(({ a, b }) => { neighbors.get(data.nodes[a].id)!.add(b); neighbors.get(data.nodes[b].id)!.add(a) })
  const n = data.nodes.length, extent = Math.max(100, Math.cbrt(n) * 48)
  const positions = data.nodes.map((_, i) => {
    const y = 1 - 2 * (i + 0.5) / Math.max(1, n), angle = i * Math.PI * (3 - Math.sqrt(5))
    const radial = Math.sqrt(1 - y * y), shell = extent * (0.38 + 0.62 * ((i * 37 % 101) / 100))
    return new THREE.Vector3(Math.cos(angle) * radial * shell, y * shell, Math.sin(angle) * radial * shell)
  })
  const velocity = positions.map(() => new THREE.Vector3())
  const radii = data.nodes.map(nd => Math.min(10, 2.4 + Math.sqrt(nd.links) * 0.65))
  const colors = data.nodes.map(nd => folderColor(nd.folder))
  const geometry = new THREE.SphereGeometry(1, 14, 10), material = new THREE.MeshBasicMaterial()
  const spheres = new THREE.InstancedMesh(geometry, material, n)
  spheres.instanceMatrix.setUsage(THREE.DynamicDrawUsage); spheres.frustumCulled = false; scene.add(spheres)
  const linePositions = new Float32Array(edges.length * 6), lineColors = new Float32Array(edges.length * 6)
  const lineGeometry = new THREE.BufferGeometry()
  lineGeometry.setAttribute('position', new THREE.BufferAttribute(linePositions, 3).setUsage(THREE.DynamicDrawUsage))
  lineGeometry.setAttribute('color', new THREE.BufferAttribute(lineColors, 3))
  const lineMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.65, depthWrite: false })
  const lines = new THREE.LineSegments(lineGeometry, lineMaterial)
  lines.frustumCulled = false; scene.add(lines)
  const selection = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), new THREE.MeshBasicMaterial({ color: '#f8fafc', wireframe: true, transparent: true, opacity: 0.9 }))
  selection.visible = false; scene.add(selection)
  const dummy = new THREE.Object3D(), delta = new THREE.Vector3(), tint = new THREE.Color()
  let selected: string | null = null, hover: number | null = null, query = '', alpha = 0.65, steps = 0, raf = 0, lastDiagnostic = 0, disposed = false
  function matrices() {
    positions.forEach((p, i) => { dummy.position.copy(p); dummy.scale.setScalar(radii[i]); dummy.updateMatrix(); spheres.setMatrixAt(i, dummy.matrix) })
    spheres.instanceMatrix.needsUpdate = true
    edges.forEach(({ a, b }, i) => { positions[a].toArray(linePositions, i * 6); positions[b].toArray(linePositions, i * 6 + 3) })
    lineGeometry.attributes.position.needsUpdate = true
    spheres.computeBoundingSphere()
  }
  function highlight(id: string | null, text: string) {
    selected = id; query = text.trim().toLowerCase()
    const near = selected ? neighbors.get(selected) : undefined
    const matches = data.nodes.map(nd => !query || `${nd.title} ${nd.id} ${nd.folder}`.toLowerCase().includes(query))
    data.nodes.forEach((nd, i) => {
      const active = selected ? nd.id === selected || near?.has(i) : matches[i]
      tint.copy(colors[i]).multiplyScalar(active ? 1 : 0.15)
      if (i === hover) tint.lerp(new THREE.Color('#ffffff'), 0.45)
      spheres.setColorAt(i, tint)
    })
    if (spheres.instanceColor) spheres.instanceColor.needsUpdate = true
    edges.forEach(({ a, b }, i) => {
      const active = selected ? data.nodes[a].id === selected || data.nodes[b].id === selected : query ? matches[a] || matches[b] : false
      const color = active ? new THREE.Color(selected ? '#38bdf8' : '#fbbf24') : new THREE.Color(selected || query ? '#111a24' : '#344453')
      color.toArray(lineColors, i * 6); color.toArray(lineColors, i * 6 + 3)
    })
    lineGeometry.attributes.color.needsUpdate = true
  }
  function tick() {
    if (alpha < 0.009 || steps >= 250) return
    const stride = Math.max(1, Math.ceil(n / 1200))
    for (let i = 0; i < n; i++) for (let j = i + 1 + steps % stride; j < n; j += stride) {
      delta.subVectors(positions[i], positions[j])
      const force = Math.min(5, 1200 * stride * alpha / Math.max(4, delta.lengthSq()))
      delta.normalize().multiplyScalar(force); velocity[i].add(delta); velocity[j].sub(delta)
    }
    for (const { a, b } of edges) {
      delta.subVectors(positions[b], positions[a])
      const distance = delta.length() || 1
      delta.multiplyScalar(0.018 * (distance - 65) * alpha / distance); velocity[a].add(delta); velocity[b].sub(delta)
    }
    positions.forEach((p, i) => { velocity[i].addScaledVector(p, -0.002 * alpha).multiplyScalar(0.78).clampLength(0, 8); p.add(velocity[i]) })
    alpha *= 0.981; steps++; matrices()
  }
  function fit() {
    if (!positions.length) return
    const bound = new THREE.Box3().setFromPoints(positions).getBoundingSphere(new THREE.Sphere())
    const direction = camera.position.clone().sub(controls.target).normalize()
    if (direction.lengthSq() < 0.1) direction.set(0.7, 0.45, 1).normalize()
    const halfFov = THREE.MathUtils.degToRad(camera.fov * 0.5)
    const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect))
    const distance = Math.max(100, bound.radius / Math.sin(angle) * 1.13)
    controls.target.copy(bound.center); camera.position.copy(bound.center).addScaledVector(direction, distance)
    camera.lookAt(controls.target); controls.update()
  }
  function reset() {
    controls.reset(); camera.up.set(0, 1, 0); camera.position.set(extent * 0.8, extent * 0.5, extent * 1.5); controls.target.set(0, 0, 0); fit()
  }
  function focus(id: string) {
    const i = index.get(id)
    if (i === undefined) return
    const direction = camera.position.clone().sub(controls.target).normalize()
    controls.target.copy(positions[i]); camera.position.copy(positions[i]).addScaledVector(direction, 180)
    camera.lookAt(controls.target); controls.update()
  }
  const observer = new ResizeObserver(() => {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight)
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); controls.handleResize()
  })
  observer.observe(host)
  renderer.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight))
  camera.aspect = Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight); camera.updateProjectionMatrix()
  matrices(); highlight(null, ''); reset()
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2()
  function pick(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2)
    camera.updateMatrixWorld(); spheres.updateMatrixWorld(); raycaster.setFromCamera(pointer, camera)
    return raycaster.intersectObject(spheres)[0]?.instanceId ?? null
  }
  let down: { x: number; y: number; id: number; moved: boolean } | null = null
  function pointerDown(e: PointerEvent) {
    controls.mouseButtons.LEFT = e.shiftKey ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE
    canvas.focus({ preventScroll: true })
    if (e.button === 0) down = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false }
  }
  function pointerMove(e: PointerEvent) {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) down.moved = true
    if (e.buttons) return
    const next = pick(e)
    if (next !== hover) { hover = next; canvas.style.cursor = hover === null ? 'grab' : 'pointer'; onHover(hover); highlight(selected, query) }
  }
  function pointerUp(e: PointerEvent) {
    if (down?.id === e.pointerId && !down.moved) { const i = pick(e); onSelect(i === null ? null : data.nodes[i].id) }
    down = null
  }
  function pointerLeave() { hover = null; onHover(null); highlight(selected, query) }
  function pointerCancel() { down = null; pointerLeave() }
  function keyboard(e: KeyboardEvent) {
    const key = e.key.toLowerCase(), offset = camera.position.clone().sub(controls.target)
    const right = new THREE.Vector3().crossVectors(camera.up, offset).normalize()
    if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
      const axis = key === 'arrowleft' || key === 'arrowright' ? camera.up.clone().normalize() : right
      const rotation = new THREE.Quaternion().setFromAxisAngle(axis, (key === 'arrowleft' || key === 'arrowup' ? 1 : -1) * 0.12)
      offset.applyQuaternion(rotation); camera.up.applyQuaternion(rotation); camera.position.copy(controls.target).add(offset)
    } else if (['w', 'a', 's', 'd'].includes(key)) {
      const shift = (key === 'a' || key === 'd' ? right : camera.up.clone().normalize()).multiplyScalar(offset.length() * 0.04 * (key === 'a' || key === 's' ? -1 : 1))
      controls.target.add(shift); camera.position.add(shift)
    } else if (key === 'q' || key === 'e') camera.up.applyAxisAngle(offset.clone().normalize(), key === 'q' ? 0.12 : -0.12)
    else if (key === '+' || key === '=' || key === '-') camera.position.copy(controls.target).add(offset.multiplyScalar(key === '-' ? 1.12 : 0.88).clampLength(controls.minDistance, controls.maxDistance))
    else if (key === 'r' || key === 'home') reset()
    else if (key === 'escape') onSelect(null)
    else return
    e.preventDefault(); camera.lookAt(controls.target); controls.update()
  }
  const contextMenu = (e: Event) => e.preventDefault()
  canvas.addEventListener('pointerdown', pointerDown, true); canvas.addEventListener('pointermove', pointerMove); canvas.addEventListener('pointerup', pointerUp)
  canvas.addEventListener('pointerleave', pointerLeave); canvas.addEventListener('pointercancel', pointerCancel); canvas.addEventListener('keydown', keyboard); canvas.addEventListener('contextmenu', contextMenu)
  function render(now: number) {
    if (disposed) return
    tick(); controls.update()
    const selectedIndex = selected ? index.get(selected) : undefined
    selection.visible = selectedIndex !== undefined
    if (selectedIndex !== undefined) { selection.position.copy(positions[selectedIndex]); selection.scale.setScalar(radii[selectedIndex] * 1.45) }
    renderer.render(scene, camera)
    if (now - lastDiagnostic > 250) {
      lastDiagnostic = now
      canvas.dataset.camera = JSON.stringify({ position: camera.position.toArray(), up: camera.up.toArray(), target: controls.target.toArray() })
      canvas.dataset.nodeCount = String(n); canvas.dataset.edgeCount = String(edges.length)
      canvas.dataset.layoutDepth = String(n ? Math.max(...positions.map(p => p.z)) - Math.min(...positions.map(p => p.z)) : 0)
      canvas.dataset.projectedNodes = JSON.stringify(positions.map((p, i) => { const projected = p.clone().project(camera); return { id: data.nodes[i].id, x: (projected.x + 1) * host.clientWidth / 2, y: (1 - projected.y) * host.clientHeight / 2, z: projected.z } }))
    }
    raf = requestAnimationFrame(render)
  }
  raf = requestAnimationFrame(render)
  return { controller: { fit, reset, focus, highlight }, dispose: () => {
    disposed = true; cancelAnimationFrame(raf); observer.disconnect(); controls.dispose()
    canvas.removeEventListener('pointerdown', pointerDown, true); canvas.removeEventListener('pointermove', pointerMove); canvas.removeEventListener('pointerup', pointerUp)
    canvas.removeEventListener('pointerleave', pointerLeave); canvas.removeEventListener('pointercancel', pointerCancel); canvas.removeEventListener('keydown', keyboard); canvas.removeEventListener('contextmenu', contextMenu)
    geometry.dispose(); material.dispose(); lineGeometry.dispose(); lineMaterial.dispose(); selection.geometry.dispose(); (selection.material as THREE.Material).dispose()
    renderer.dispose(); renderer.forceContextLoss(); canvas.remove()
  } }
}

export default function BrainView({ onOpenNote }: Props) {
  const [data, setData] = useState<MemoryGraphData | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null), [hoverIndex, setHoverIndex] = useState<number | null>(null), [query, setQuery] = useState('')
  const host = useRef<HTMLDivElement>(null), controller = useRef<SceneController | null>(null), request = useRef(0)
  const load = useCallback(async () => {
    const id = ++request.current
    setLoading(true); setError(null)
    try { const graph = await memoryGraph(); if (id !== request.current) return; setData(graph); setSelectedId(null); setHoverIndex(null) }
    catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : String(e)) }
    finally { if (id === request.current) setLoading(false) }
  }, [])
  useEffect(() => { void load(); return () => { request.current++ } }, [load])
  useEffect(() => {
    if (!host.current || !data || !data.nodes.length) return
    try {
      const mounted = mountGraph(host.current, data, setSelectedId, setHoverIndex); controller.current = mounted.controller
      return () => { controller.current = null; mounted.dispose() }
    } catch (e) { setError(`3D graph could not start: ${e instanceof Error ? e.message : String(e)}. WebGL is required.`) }
  }, [data])
  useEffect(() => { controller.current?.highlight(selectedId, query) }, [selectedId, query, data])
  const matches = data?.nodes.filter(n => `${n.title} ${n.id} ${n.folder}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => b.links - a.links) || []
  const selected = data?.nodes.find(n => n.id === selectedId), hovered = hoverIndex === null ? null : data?.nodes[hoverIndex]
  const relatedIds = new Set(data?.edges.flatMap(e => e.from === selectedId ? [e.to] : e.to === selectedId ? [e.from] : []) || [])
  function selectAndFocus(id: string) { setSelectedId(id); controller.current?.focus(id) }
  return <div className="h-full flex flex-col min-h-0" data-testid="brain-3d">
    <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-line bg-elevated/40">
      <Brain size={16} className="text-accent shrink-0" />
      <h2 className="text-section font-semibold">Your notes as a map</h2>
      {data && <span className="text-caption text-faint">{data.nodes.length} notes · {data.edges.length} links</span>}
      <div className="flex-1" />
      <div className="relative w-[220px] max-w-full">
        <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <input aria-label="Find a note" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches[0]) selectAndFocus(matches[0].id) }} placeholder="Find a note" className="input w-full !pl-8" />
      </div>
      <button className="btn btn-icon" aria-label="Fit graph to view" title="Show all of it" onClick={() => controller.current?.fit()}><Maximize2 size={16} /></button>
      <button className="btn btn-icon" aria-label="Reset 3D camera" title="Reset camera (R)" onClick={() => controller.current?.reset()}><RotateCcw size={16} /></button>
      <button className="btn btn-icon" aria-label="Refresh vault graph" title="Read your notes again" disabled={loading} onClick={() => void load()}><RefreshCw size={16} /></button>
    </div>
    <div className="relative flex-1 min-h-0 overflow-hidden">
      <div ref={host} className="absolute inset-0" />
      {loading && <div className="absolute inset-0 grid place-items-center pointer-events-none z-20" role="status"><div className="card px-4 py-3 flex items-center gap-2 text-caption text-dim"><Loader2 size={16} className="animate-spin" />Mapping vault links…</div></div>}
      {error && <div className="absolute inset-0 grid place-items-center z-20"><div className="card mx-4 p-4 text-body text-bad border-bad/40 max-w-xl" role="alert"><p>{error}</p><button className="btn mt-3" onClick={() => void load()}>Retry</button></div></div>}
      {!loading && !error && data?.nodes.length === 0 && <div className="absolute inset-0 grid place-items-center text-body text-dim" role="status">No notes in your notes folder yet.</div>}
      {query.trim() && !error && <div className="absolute top-3 left-3 card p-2 w-[260px] max-w-[80%] max-h-[40%] overflow-auto z-10" aria-label="Matching vault notes">
        <div className="px-2 py-1 text-caption text-faint">{matches.length} matching notes</div>
        {matches.slice(0, 25).map(n => <button key={n.id} className="block w-full text-left px-2 py-1 rounded-lg hover:bg-elevated text-body truncate" title={n.id} onClick={() => selectAndFocus(n.id)}>{n.title}</button>)}
        {matches.length > 25 && <p className="text-caption text-faint px-2 py-1">Showing first 25, narrow your search.</p>}
      </div>}
      {hovered && !error && <div className="absolute right-3 top-3 card px-3 py-2 max-w-[280px] pointer-events-none z-10"><div className="text-body font-semibold">{hovered.title}</div><div className="text-caption text-dim break-all">{hovered.id}</div><div className="text-caption text-faint mt-1">{hovered.in} in · {hovered.out} out · click to select</div></div>}
      {selected && !error && <section className="absolute left-3 bottom-16 card p-4 w-[300px] max-w-[85%] max-h-[45%] overflow-auto z-10" aria-label="Selected note" data-selected-note={selected.id}>
        <h3 className="text-section font-semibold mb-1">{selected.title}</h3>
        <p className="text-caption text-faint break-all mb-1">{selected.id}</p>
        <p className="text-caption text-dim mb-3">{relatedIds.size} connected notes · {selected.in} in / {selected.out} out</p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-sm btn-accent" onClick={() => onOpenNote(selected.id)}>Open note</button>
          <button className="btn btn-sm" onClick={() => controller.current?.focus(selected.id)}><Crosshair size={14} />Focus</button>
          <button className="btn btn-sm" onClick={() => setSelectedId(null)}>Clear</button>
        </div>
        {relatedIds.size > 0 && <div className="mt-3 border-t border-line pt-2">{data?.nodes.filter(n => relatedIds.has(n.id)).slice(0, 8).map(n => <button key={n.id} className="block text-caption text-dim hover:text-accent w-full text-left truncate py-1" onClick={() => selectAndFocus(n.id)} title={n.id}>{n.title}</button>)}</div>}
      </section>}
      <div className="absolute bottom-0 inset-x-0 px-3 py-2 border-t border-line bg-elevated/90 text-caption text-dim pointer-events-none select-none z-10">Drag to turn it. Scroll to zoom. Right-drag to move it. Click a note to pick it. Keys: arrows turn, W A S D move, Q and E tilt, R starts over.</div>
    </div>
  </div>
}
