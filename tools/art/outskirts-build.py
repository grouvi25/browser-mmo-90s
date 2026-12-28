"""
Пригород: собирает карту игры из «Атласа мира» художника (Дима 27.12).

    python -I tools/art/outskirts-build.py <папка атласа> [папка новых фонов]

В папке: Мир.json (45 участков, 195 моделей, 4510 предметов), Карты/<район>/
(фоны участков, Тени.png, Препятствия.png), Декор/, Огонь/. Перерисованные фоны
(Дима 28.12) лежат во второй папке с теми же именами: Карты/<район>/Фрагменты/.
Имена из архива с Мака приводим к обычной «й» (NFC) до запуска.

Пишет:
  frontend/src/pages/outskirts/assets/ground-*.webp  земля с тенями, куски 1600×800
  frontend/src/pages/outskirts/assets/d*.webp        предметы
  frontend/src/pages/outskirts/assets/{world,flame}.webp  мир целиком мелко, огонь
  frontend/src/pages/outskirts/outskirts-map.data.ts
  backend/src/modules/outskirts/outskirts-map.data.ts  (та же карта без картинок)

В атласе ноль координат в первом районе, а мир уходит влево и вверх; в игре
координаты от левого верхнего угла поля (сдвиг на «начало_общего_полотна»).

Где нельзя ходить: «Препятствия» районов и контуры предметов. У части вещей
первого участка (дом, бочки, лавки, столбы ворот) в масках пусто, хотя в
таблице стоит «По маске»: им берём низ силуэта. Куда от ворот не дойти, тоже
закрыто: сервер и игра спрашивают одну сетку.

Персонажи и боты — tools/art/outskirts-anim.py.
"""
import glob
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None
KIT = sys.argv[1]
GROUNDS = sys.argv[2] if len(sys.argv) > 2 else KIT
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FRONT = os.path.join(ROOT, 'frontend', 'src', 'pages', 'outskirts')
BACK = os.path.join(ROOT, 'backend', 'src', 'modules', 'outskirts')
ASSETS = os.path.join(FRONT, 'assets')

ID = 'world-2712'          # другая карта — другое имя: сервер уберёт старые места
CELL = 16
MASK = 8                   # общая маска: столько px мира в точке
TILE_W, TILE_H = 1600, 800
OVERVIEW = 20              # мир целиком: столько px мира в точке
FAR = 4                    # в этом масштабе мир собирается перед уменьшением

# Ворота первого участка: проём между столбами и место за ними (в координатах атласа).
GATE = {'key': 'west', 'x': 3320, 'y': 3148, 'w': 40, 'h': 144, 'to': '/'}
SPAWN = {'x': 3500, 'y': 3150}

world = json.load(open(os.path.join(KIT, 'Мир.json'), encoding='utf-8'))
DX, DY = (-v for v in world['начало_общего_полотна'])
W, H = world['размер_общего_полотна']
GW, GH = W // CELL, H // CELL
objects = sorted(world['объекты'], key=lambda o: (o['глубина'], o['очередь']))


def path(name, root=KIT):
    return os.path.join(root, *name.split('/'))


def shift(p):
    return p[0] + DX, p[1] + DY


# ── Где нельзя ходить ────────────────────────────────────────
walls = Image.new('L', (W // MASK, H // MASK), 255)
for d in world['районы']:
    x, y = shift(d['начало'])
    w, h = d['размер']
    m = Image.open(path(d['маска'])).convert('L')
    if d['масштаб_маски'] < MASK:
        # Точная маска: клетка занята, если предмет закрывает её хотя бы на четверть.
        m = m.resize((w // MASK, h // MASK), Image.BOX).point(lambda v: 255 if v >= 64 else 0)
    walls.paste(m, (x // MASK, y // MASK))
draw = ImageDraw.Draw(walls)
for o in objects:
    if o['контур_мира']:
        draw.polygon([((x + DX) / MASK, (y + DY) / MASK) for x, y in o['контур_мира']], fill=255)

SOLID = {  # нижняя доля силуэта, где стоит сам предмет
    'гараж': 0.42, 'сторожка': 0.42, 'машина': 0.55, 'столб': 0.2, 'стена': 0.25, 'секция': 1.0, 'камень': 0.6,
    'бочка': 0.45, 'ящик': 0.45, 'поддон': 0.45, 'блок': 0.45, 'лавка': 0.45, 'урна': 0.45, 'шина': 0.45, 'лист': 0.45,
}
names = {m['код']: m['название'] for m in world['модели']}


def solid_share(o):
    head = names[o['модель']].lower().split()
    if head[0] in ('куст', 'дерево', 'берёза', 'доска', 'щепка', 'кирпич', 'чурбак', 'камешек'):
        return None
    if names[o['модель']].lower().startswith(('кирпичная сторожка',)):
        return SOLID['сторожка']
    return next((SOLID[k] for word in head[:2] for k in SOLID if word.startswith(k)), None)


added = []
for o in objects:
    if o['препятствие'] != 'По маске' or o['слой'] == 'Земля':
        continue
    share = solid_share(o)
    x, y = shift(o['мир'])
    w, h = o['размер']
    if not share:
        continue
    box = (x // MASK, int(y + h * (1 - share)) // MASK, (x + w - 1) // MASK + 1, (y + h - 1) // MASK + 1)
    part = walls.crop(box)
    if part.histogram()[255] >= part.width * part.height * 0.12:
        continue
    alpha = Image.open(path(o['файл'])).convert('RGBA').crop(o['обрезка']).resize((w, h)).split()[3]
    if o['отразить']:
        alpha = alpha.transpose(Image.FLIP_LEFT_RIGHT)
    top = int(h * (1 - share))
    low = alpha.crop((0, top, w, h)).point(lambda v: 255 if v > 96 else 0)
    bb = low.getbbox()
    draw.rectangle([(x + bb[0]) // MASK, (y + top + bb[1]) // MASK, (x + bb[2] - 1) // MASK, (y + top + bb[3] - 1) // MASK], fill=255)
    added.append(o['объект'])

# Клетка сетки — 2×2 точки маски: занята хоть одна — не пройти (стволы и заборы тоньше клетки).
raw = walls.load()
free = [bytearray(GW) for _ in range(GH)]
k = CELL // MASK
for gy in range(GH):
    for gx in range(GW):
        if not any(raw[gx * k + i, gy * k + j] for i in range(k) for j in range(k)):
            free[gy][gx] = 1
gate = {**GATE, 'x': GATE['x'] + DX, 'y': GATE['y'] + DY}
spawn = {'x': SPAWN['x'] + DX, 'y': SPAWN['y'] + DY}

# Только то, куда можно дойти от ворот.
grid = [bytearray(GW) for _ in range(GH)]
todo = [(spawn['x'] // CELL, spawn['y'] // CELL)]
if not free[todo[0][1]][todo[0][0]]:
    raise SystemExit('точка входа в препятствии')
grid[todo[0][1]][todo[0][0]] = 1
while todo:
    cx, cy = todo.pop()
    for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
        if 0 <= nx < GW and 0 <= ny < GH and free[ny][nx] and not grid[ny][nx]:
            grid[ny][nx] = 1
            todo.append((nx, ny))
if not grid[(gate['y'] + gate['h'] // 2) // CELL][(gate['x'] + gate['w'] // 2) // CELL]:
    raise SystemExit('ворота закрыты')
sections = []
for s in world['участки']:
    x, y = shift(s['мир'])
    w, h = world['размер_участка']
    open_cells = sum(sum(grid[gy][x // CELL:(x + w) // CELL]) for gy in range(y // CELL, (y + h) // CELL))
    share = open_cells / (w * h / CELL / CELL)
    if share < 0.35:
        print('мало прохода:', s['код'], s['название'], round(share, 2))
    sections.append({'name': s['название'], 'district': s['район'], 'x': x, 'y': y})

# Сетка длинами: сколько клеток подряд нельзя, потом сколько можно, и так далее (в системе 36).
DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz'


def b36(n):
    s = ''
    while True:
        s = DIGITS[n % 36] + s
        n //= 36
        if not n:
            return s


runs, value, count = [], 0, 0
for row in grid:
    for v in row:
        if v == value:
            count += 1
        else:
            runs.append(b36(count))
            value, count = v, 1
runs.append(b36(count))

# Сплошные прямоугольники поля: по ним камера не заглядывает за край.
rooms = [
    {'x': 0, 'y': -5440 + 4800 + DY, 'w': W, 'h': 4800},
    {'x': 3200 + DX, 'y': 0, 'w': 12800, 'h': H},
]

# ── Картинки ─────────────────────────────────────────────────
for old in glob.glob(os.path.join(ASSETS, 'ground*.webp')) + glob.glob(os.path.join(ASSETS, 'd[0-9]*.webp')):
    os.remove(old)
pool = ThreadPoolExecutor(4)
jobs = []


def save(im, name, quality):
    jobs.append(pool.submit(im.save, os.path.join(ASSETS, name), 'WEBP', quality=quality, method=5))


def paste_object(canvas, o, ox, oy):
    im = Image.open(path(o['файл'])).convert('RGBA').crop(o['обрезка']).resize(tuple(o['размер']), Image.LANCZOS)
    if o['отразить']:
        im = im.transpose(Image.FLIP_LEFT_RIGHT)
    canvas.alpha_composite(im, (o['мир'][0] - ox, o['мир'][1] - oy))


tiles = []
far = Image.new('RGB', (W // FAR, H // FAR))
field = Image.new('L', (W // OVERVIEW, H // OVERVIEW), 0)  # где поле, а где пустота
for d in world['районы']:
    ox, oy = d['начало']
    ground = Image.new('RGBA', tuple(d['размер']))
    for s in world['участки']:
        if s['район'] == d['название']:
            ground.paste(Image.open(path(s['файл'], GROUNDS)).convert('RGBA'), (s['мир'][0] - ox, s['мир'][1] - oy))
    # Лежащее на земле (причал, мосты) — под тенями и под персонажами, вместе с фоном.
    for o in objects:
        if o['слой'] == 'Земля' and o['район'] == d['название']:
            paste_object(ground, o, ox, oy)
    ground.alpha_composite(Image.open(path(d['тени'])).convert('RGBA'))
    ground = ground.convert('RGB')
    x, y = shift(d['начало'])
    for ty in range(0, ground.height, TILE_H):
        for tx in range(0, ground.width, TILE_W):
            col, row = (x + tx) // TILE_W, (y + ty) // TILE_H
            name = f'ground-{col:02d}-{row:02d}.webp'
            save(ground.crop((tx, ty, tx + TILE_W, ty + TILE_H)), name, 60)
            tiles.append({'file': name, 'x': x + tx, 'y': y + ty})
    far.paste(ground.reduce(FAR), (x // FAR, y // FAR))
    field.paste(255, (x // OVERVIEW, y // OVERVIEW, (x + ground.width) // OVERVIEW, (y + ground.height) // OVERVIEW))
for o in objects:
    if o['слой'] != 'Земля':
        x, y = shift(o['мир'])
        im = Image.open(path(o['файл'])).convert('RGBA').crop(o['обрезка']).resize([max(1, round(v / FAR)) for v in o['размер']], Image.LANCZOS)
        if o['отразить']:
            im = im.transpose(Image.FLIP_LEFT_RIGHT)
        far.paste(im, (x // FAR, y // FAR), im)
overview = far.reduce(OVERVIEW // FAR)
overview.putalpha(field)
save(overview, 'world.webp', 60)
flame = world['огонь']
save(Image.open(path(flame['файл'])).convert('RGBA'), 'flame.webp', 85)

# Предмет: своя картинка на модель и вырезку. Крупнее вдвое против карты — для экранов с высокой плотностью.
standing = [o for o in objects if o['слой'] != 'Земля']
biggest = {}
for o in standing:
    key = (o['модель'], tuple(o['обрезка']))
    w, h = o['размер']
    bw, bh, n = biggest.get(key, (0, 0, 0))
    biggest[key] = (max(bw, w), max(bh, h), n + 1)
sprites, index = [], {}
for key in sorted(biggest, key=lambda k: (k[0], -biggest[k][2])):
    model, crop = key
    num = int(model[1:])
    same = sum(1 for s in sprites if s['id'] == num)
    file = f"d{num:03d}{'abcd'[same - 1] if same else ''}.webp"
    source = next(o['файл'] for o in standing if o['модель'] == model)
    im = Image.open(path(source)).convert('RGBA').crop(crop)
    bw, bh, _ = biggest[key]
    k2 = min(1, 2 * max(bw / im.width, bh / im.height))
    save(im.resize((max(1, round(im.width * k2)), max(1, round(im.height * k2))), Image.LANCZOS), file, 84)
    index[key] = len(sprites)
    sprites.append({'id': num, 'file': file, 'w': bw, 'h': bh})

# Опора твёрдого предмета: кто стоит сбоку от неё, рисуется перед предметом.
decor = []
fire = None
for o in standing:
    x, y = shift(o['мир'])
    w, h = o['размер']
    row = [index[(o['модель'], tuple(o['обрезка']))], x, y, w, h, 1 if o['отразить'] else 0]
    points = o['контур_мира']
    if points:
        xs, ys = [p[0] + DX for p in points], [p[1] + DY for p in points]
        if max(xs) - min(xs) >= 40:
            row += [min(xs), min(ys), max(xs), max(ys)]
    elif o['препятствие'] == 'По маске' and solid_share(o):
        row += [x, int(y + h * (1 - min(0.5, solid_share(o)))), x + w, y + h]
    if o['номер'] == flame['номер']:
        fire = {'at': len(decor), 'dx': flame['смещение'][0], 'dy': flame['смещение'][1], 'w': flame['кадр'][0], 'h': flame['кадр'][1], 'frames': flame['кадров'], 'ms': flame['время_мс']}
    decor.append(row)
for job in jobs:
    job.result()

base = {'id': ID, 'w': W, 'h': H, 'cell': CELL, 'cols': GW, 'rows': GH, 'exits': [gate], 'spawn': spawn, 'grid': ','.join(runs)}
HEAD = '// Собрано tools/art/outskirts-build.py из «Атласа мира» художника (Дима 27.12). Руками не править.\n'


def module(name, data, extra=''):
    return HEAD + extra + f'export const {name} = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n'


def write(folder, text):
    open(os.path.join(folder, 'outskirts-map.data.ts'), 'w', encoding='utf-8', newline='\n').write(text)


write(BACK, module('OUTSKIRTS_MAP', base))
rows = '[\n' + ',\n'.join(json.dumps(r, separators=(',', ':')) for r in decor) + '\n]\n'
write(FRONT, module('OUTSKIRTS_MAP', {**base, 'tile': {'w': TILE_W, 'h': TILE_H}, 'tiles': tiles, 'rooms': rooms, 'sections': sections, 'section': {'w': 3200, 'h': 1600}, 'sprites': sprites, 'fire': fire})
      + '/** Предметы от дальнего к ближнему: номер в sprites, x, y, ширина, высота, отразить, опора x0, y0, x1, y1 (если есть). */\n'
      + 'export const OUTSKIRTS_DECOR: number[][] = ' + rows)

# Проверка глазами: мир с красной заливкой непроходимого.
check = Image.new('RGB', (GW, GH), (40, 40, 40))
check.paste(overview.convert('RGB').resize((GW, GH)), (0, 0))
px = check.load()
for gy in range(GH):
    for gx in range(GW):
        if not grid[gy][gx]:
            r, g, b = px[gx, gy]
            px[gx, gy] = (min(255, r // 2 + 128), g // 2, b // 2)
out = os.path.join(os.path.dirname(os.path.abspath(KIT)), 'prev')
os.makedirs(out, exist_ok=True)
check.save(os.path.join(out, 'walk-check.png'))
total = sum(map(sum, free))
opened = sum(map(sum, grid))
print('поле', W, H, 'кусков', len(tiles), 'предметов', len(decor), 'картинок', len(sprites), 'проходимо', opened, 'отрезано', total - opened, 'дополнено опор', len(added), 'сетка', len(','.join(runs)))
