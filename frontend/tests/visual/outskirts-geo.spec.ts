import { expect, test } from '@playwright/test'
import { DECOR, MAP, cameraAt, decorIn, findPath, pathLength, sectionAt, segmentWalkable, trimEnd, walkable } from '../../src/pages/outskirts/outskirts-geo'

/** Точка из «Мира» художника в координатах игры. */
const at = (x: number, y: number) => ({ x: x + 12800, y: y + 5440 })
const onMap = (x: number, y: number, w: number, h: number) => MAP.rooms.some(r => x >= r.x - 0.5 && y >= r.y - 0.5 && x + w <= r.x + r.w + 0.5 && y + h <= r.y + r.h + 0.5)

test('пригород: путь ведёт за ворота, через мост и в лес, а в озеро — нет', () => {
  const ways = [
    [MAP.spawn, at(2700, 3200)],
    [at(11160, 2100), at(11160, 2850)],
    [at(5398, -400), at(5398, -1000)],
  ]
  for (const [from, to] of ways) {
    const path = findPath(from, to)
    expect(path).not.toBeNull()
    for (let i = 1; i < path!.length; i++) expect(segmentWalkable(path![i - 1], path![i])).toBe(true)
    expect(pathLength(path!)).toBeLessThan(5000)
  }
  expect(findPath(MAP.spawn, { x: 4800, y: 7200 })).toBeNull()
  // Весь мир насквозь: далеко, но считается быстро.
  const started = Date.now()
  expect(findPath(at(-12000, 3000), at(21000, 600))).not.toBeNull()
  expect(Date.now() - started).toBeLessThan(3000)
})

// №300: стоишь вплотную к ёлке — путь начинался внутри неё, и сервер не пускал никуда.
test('пригород: от края ёлки можно уйти в любую сторону и подойти к находке', () => {
  const edges = [[18063.766537296793, 8270.83268648397], [23615.542584591323, 9390.627753773972], [17247.75105780561, 8176.7468265831685], [18143.754552799724, 1423.183473745354], [18064.4, 8270.8]]
  let checked = 0
  for (const [x, y] of edges) for (let angle = 0; angle < 360; angle += 15) {
    const to = { x: x + Math.cos(angle * Math.PI / 180) * 150.3, y: y + Math.sin(angle * Math.PI / 180) * 150.3 }
    const full = findPath({ x, y }, to)
    if (!full) continue
    for (const path of [full, trimEnd(full, 33.6)]) {
      expect(path.every(p => Number.isInteger(p.x) && Number.isInteger(p.y) && walkable(p.x, p.y))).toBe(true)
      for (let i = 1; i < path.length; i++) expect(segmentWalkable(path[i - 1], path[i])).toBe(true)
      checked++
    }
  }
  expect(checked).toBeGreaterThan(200)
})

test('пригород: камера не заглядывает за край поля, предметы вокруг экрана находятся все', () => {
  for (const [w, h] of [[1100, 540], [760, 1180]]) {
    for (let x = 100; x < MAP.w; x += 1370) for (let y = 100; y < MAP.h; y += 730) {
      if (!walkable(x, y)) continue
      const cam = cameraAt({ x: x - w / 2, y: y - h / 2 }, w, h, { x, y })
      expect(onMap(cam.x, cam.y, w, h), `${x},${y}`).toBe(true)
      expect(x >= cam.x && x <= cam.x + w && y >= cam.y && y <= cam.y + h).toBe(true)
      const seen = DECOR.filter(d => d.x < cam.x + w && d.x + d.w > cam.x && d.y < cam.y + h && d.y + d.h > cam.y)
      expect(decorIn({ ...cam, w, h })).toEqual(seen)
    }
  }
})

test('пригород: участок под ногами', () => {
  expect(sectionAt(MAP.spawn)).toMatchObject({ name: 'Первый участок', district: 'Пригород' })
  expect(sectionAt(at(5398, -1000))).toMatchObject({ district: 'Лес' })
  expect(sectionAt({ x: 100, y: 100 })).toBeNull()
})
