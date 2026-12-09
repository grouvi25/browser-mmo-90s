// =============================================================
// Пригород: мини-карта (№228, №233). Игроки просили карту, «чтоб
// ориентироваться», и «точку города»: карта v2 большая, легко
// заблудиться. В углу — весь пригород уменьшенным фоном, жёлтая точка —
// где вы, рамка — что сейчас на экране, домик — ворота в город.
//
// Клики проходят сквозь мини-карту на большую: угол карты под ней
// остаётся живым. Спрятать и показать — кнопкой «Карта» в полосе.
// =============================================================
import { useEffect, useRef } from 'react'
import { MAP, type Point } from './outskirts-geo'

const GROUND_FILES = import.meta.glob('./assets/ground-*.webp', { eager: true, import: 'default' }) as Record<string, string>

export type MinimapView = { me: Point | null; view: { x: number; y: number; w: number; h: number } | null }

/** Масштаб: сколько пикселей карты в одном пикселе мини-карты. Ширина задаётся стилем, высота — по пропорции карты. */
function minimapScale(width: number): number {
  return MAP.w / Math.max(1, width)
}

/** Точка карты → точка мини-карты шириной width. */
function toMinimap(p: Point, width: number): Point {
  const k = minimapScale(width)
  return { x: p.x / k, y: p.y / k }
}

export function OutskirtsMinimap({ read }: { read: () => MinimapView }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const readRef = useRef(read)
  readRef.current = read

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const tiles = MAP.tiles.map(tile => {
      const img = new Image()
      img.decoding = 'async'
      img.src = GROUND_FILES[`./assets/${tile.file}`] ?? ''
      return { ...tile, img }
    })
    // Фон рисуем один раз (и заново, когда догрузятся куски или сменится размер).
    const ground = document.createElement('canvas')
    let groundKey = ''
    let frame = 0

    const draw = (t: number) => {
      frame = requestAnimationFrame(draw)
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const cw = el.clientWidth, ch = el.clientHeight
      if (!cw || !ch) return
      const pw = Math.round(cw * dpr), ph = Math.round(ch * dpr)
      if (el.width !== pw || el.height !== ph) { el.width = pw; el.height = ph }
      const k = minimapScale(cw)

      const loaded = tiles.map(tile => tile.img.complete && tile.img.naturalWidth > 0 ? '1' : '0').join('')
      const key = `${pw}x${ph}:${loaded}`
      if (key !== groundKey) {
        groundKey = key
        ground.width = pw
        ground.height = ph
        const g = ground.getContext('2d')
        if (g) {
          g.setTransform(dpr / k, 0, 0, dpr / k, 0, 0)
          g.imageSmoothingEnabled = true
          for (const tile of tiles) {
            // Кусок ещё грузится — пока ровная земля его цвета.
            if (tile.img.complete && tile.img.naturalWidth > 0) g.drawImage(tile.img, tile.x, tile.y, tile.w + k, tile.h + k)
            else { g.fillStyle = '#5b6638'; g.fillRect(tile.x, tile.y, tile.w, tile.h) }
          }
        }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, pw, ph)
      ctx.drawImage(ground, 0, 0)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const { me, view } = readRef.current()

      // Что сейчас на экране.
      if (view) {
        ctx.strokeStyle = 'rgba(255, 244, 210, .9)'
        ctx.lineWidth = 1
        ctx.strokeRect(view.x / k + 0.5, view.y / k + 0.5, Math.max(2, view.w / k - 1), Math.max(2, view.h / k - 1))
      }

      // Ворота в город: домик у въезда.
      const gate = toMinimap(MAP.spawn, cw)
      ctx.fillStyle = '#b81e2c'
      ctx.strokeStyle = 'rgba(20, 16, 10, .9)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(gate.x, gate.y - 6)
      ctx.lineTo(gate.x + 5, gate.y - 1)
      ctx.lineTo(gate.x + 3.5, gate.y - 1)
      ctx.lineTo(gate.x + 3.5, gate.y + 4)
      ctx.lineTo(gate.x - 3.5, gate.y + 4)
      ctx.lineTo(gate.x - 3.5, gate.y - 1)
      ctx.lineTo(gate.x - 5, gate.y - 1)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()

      // Вы: жёлтая точка, чуть дышит, чтобы находилась взглядом.
      if (me) {
        const at = toMinimap(me, cw)
        const r = 3 + 0.6 * Math.sin(t / 300)
        ctx.fillStyle = '#ffe14a'
        ctx.strokeStyle = 'rgba(20, 16, 10, .95)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(at.x, at.y, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div className="outskirts-minimap" style={{ aspectRatio: `${MAP.w} / ${MAP.h}` }} role="img" aria-label="Карта пригорода: желтая точка - вы, рамка - что на экране, красный домик - ворота в город">
      <canvas ref={canvas} className="outskirts-minimap__canvas" />
      <span className="outskirts-minimap__legend" aria-hidden="true">
        <i className="is-me" /> вы <i className="is-gate" /> в город
      </span>
    </div>
  )
}
