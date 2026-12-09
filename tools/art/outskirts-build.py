"""
Пригород: собирает ассеты и карту проходимости из комплектов художника.

    python -I tools/art/outskirts-build.py <комплект 08.12> [<карта v2> [<Расстановка объектов.xlsx>]]

Комплект 08.12 (Дима 08.12): map/ (фон, Декор, «Координаты декора.csv»),
models/ (те же предметы крупно), anim/ (лист ходьбы), bots/ (боты и враги).

Карта v2 (Дима 09.12): «Координаты фрагментов.json» и пять фонов 2560×1280,
вместе поле 7680×3840 крестом. Первый участок — это поле 08.12, его предметы
и проходимость сдвигаются туда, где он лежит в общем поле. Без второго
аргумента собирается одно поле 08.12, как раньше.

Пишет:
  frontend/src/pages/outskirts/assets/*.webp   фон кусками, предметы, ходьба, боты
  frontend/src/pages/outskirts/outskirts-map.data.ts
  backend/src/modules/outskirts/outskirts-map.data.ts  (та же карта без картинок)

Где нельзя ходить, считается по самим предметам: у забора весь силуэт, у
гаража и здания нижняя часть, у дерева ствол, мелочь на земле не мешает.
Края оврагов заданы многоугольниками ниже: цвет оврага на фоне почти
не отличается от травы, по цвету его не отделить.
"""
import csv
import glob
import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

from PIL import Image, ImageChops, ImageDraw

KIT = sys.argv[1]
V2 = sys.argv[2] if len(sys.argv) > 2 else None
TABLE = sys.argv[3] if len(sys.argv) > 3 else None
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FRONT = os.path.join(ROOT, 'frontend', 'src', 'pages', 'outskirts')
BACK = os.path.join(ROOT, 'backend', 'src', 'modules', 'outskirts')
ASSETS = os.path.join(FRONT, 'assets')
os.makedirs(ASSETS, exist_ok=True)
os.makedirs(BACK, exist_ok=True)

TILE_W, TILE_H = 2560, 1280
CELL = 16

# Участок 08.12 в своих координатах. Где можно ходить: всё внутри
# многоугольника, дальше овраг (по сетке 100 px на фоне).
FIRST_WALKABLE = [
    (0, 0), (2370, 0), (2380, 300), (2360, 420), (2330, 550), (2300, 650), (2280, 780),
    (2285, 900), (2290, 990), (2240, 1035), (1900, 1060), (1440, 1065), (960, 1090),
    (480, 1105), (0, 1095),
]
# Остальные участки v2, в координатах своего куска. Куска нет в списке —
# проходим целиком. Список многоугольников: что внутри, туда можно.
TILE_WALKABLE = {
    # Внизу справа начинается овраг первого участка.
    '02': [[(0, 0), (2560, 0), (2560, 1175), (2430, 1195), (2385, 1280), (0, 1280)]],
    # Внизу овраг вдоль всего края.
    '05': [[(0, 0), (2560, 0), (2560, 1050), (2300, 1062), (2000, 1072), (1700, 1072), (1300, 1082),
            (1000, 1100), (800, 1135), (560, 1160), (300, 1125), (0, 1135)]],
}
# Выход в город один — ворота, через которые вошёл (Дима 08.12: «возвращение
# в город там же, откуда вышли»).
FIRST_EXITS = [
    {'key': 'west', 'x': 0, 'y': 540, 'w': 40, 'h': 140, 'to': '/'},
]
# Куда ставим игрока при входе: на дорогу за воротами.
FIRST_SPAWN = {'x': 230, 'y': 620}


def find(folder, prefix):
    for name in os.listdir(folder):
        if name.startswith(prefix):
            return os.path.join(folder, name)
    raise SystemExit(f'нет файла {prefix} в {folder}')


# Поле: куски фона и где лежит участок 08.12.
if V2:
    layout = json.load(open(glob.glob(os.path.join(V2, '*.json'))[0], encoding='utf-8'))
    W, H = layout['width'], layout['height']
    pieces = []
    for f in layout['fragments']:
        path = os.path.join(V2, f['file'])
        if not os.path.exists(path):
            # Имена из архива с Мака часто приезжают битыми: ищем по номеру куска.
            found = glob.glob(os.path.join(V2, '**', f['file']), recursive=True) or glob.glob(os.path.join(V2, '**', f"{f['id']}*.png"), recursive=True)
            if not found:
                raise SystemExit(f"нет куска {f['id']}")
            path = found[0]
        pieces.append({'id': f['id'], 'x': f['x'], 'y': f['y'], 'path': path})
    first = next(p for p in pieces if p['id'] == '01')
    OX, OY = first['x'], first['y']
else:
    W, H = TILE_W, TILE_H
    pieces = [{'id': '01', 'x': 0, 'y': 0, 'path': find(os.path.join(KIT, 'map'), 'Карта без')}]
    OX, OY = 0, 0
GW, GH = W // CELL, H // CELL
EXITS = [{**e, 'x': e['x'] + OX, 'y': e['y'] + OY} for e in FIRST_EXITS]
SPAWN = {'x': FIRST_SPAWN['x'] + OX, 'y': FIRST_SPAWN['y'] + OY}


def read_table(path):
    """Лист «Объекты» из xlsx: строки с ID вида 02-015, ключи — заголовки столбцов."""
    ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    z = zipfile.ZipFile(path)
    strings = [''.join(t.text or '' for t in si.iter(ns + 't')) for si in ET.fromstring(z.read('xl/sharedStrings.xml')).iter(ns + 'si')]
    out, head = [], None
    for row in ET.fromstring(z.read('xl/worksheets/sheet1.xml')).iter(ns + 'row'):
        cells = {}
        for c in row.iter(ns + 'c'):
            v = c.find(ns + 'v')
            if v is None:
                continue
            cells[re.match(r'[A-Z]+', c.get('r')).group()] = strings[int(v.text)] if c.get('t') == 's' else v.text
        values = list(cells.values())
        if values and values[0].startswith('ID '):
            head = cells
        elif head and values and re.match(r'\d\d-\d+$', values[0]):
            out.append({head[k]: v for k, v in cells.items() if k in head})
    return out


# До предлога — сам предмет: «Дерево за серым гаражом» — это дерево, а не гараж.
PLACE_WORDS = (' у ', ' за ', ' над ', ' под ', ' на ', ' в ', ' к ', ' с ', ' от ', ' перед ', ' возле ', ' слева', ' справа',
               ' южнее', ' севернее', ' восточнее', ' западнее', ' —')


def head(name: str) -> str:
    n = ' ' + name.lower() + ' '
    cut = min((n.find(w) for w in PLACE_WORDS if n.find(w) > 0), default=len(n))
    return n[:cut].strip()


def blocker(name: str):
    """Какая часть силуэта мешает пройти: (доля снизу, доля ширины по центру) или None."""
    n = head(name)
    # Растения первыми: «куст между забором и гаражом» — куст.
    if n.startswith(('берёза', 'дерево', 'молодое дерево')):
        return (0.06, 0.3)
    if 'куст' in n:
        return (0.28, 0.8)
    if 'бетонная секция' in n or 'стена' in n or 'столб' in n:
        return (1.0, 1.0)
    if 'гараж' in n or 'здание' in n:
        return (0.42, 1.0)
    if 'машина' in n:
        return (0.55, 1.0)
    if 'камешек' in n or 'доска' in n or 'щепка' in n or 'кирпич' in n or 'чурбак' in n:
        return None
    if 'камень' in n:
        return (0.6, 1.0)
    if any(k in n for k in ('бочка', 'ящик', 'поддон', 'блок', 'лавка', 'урна', 'шина', 'лист металла')):
        return (0.45, 1.0)
    return None


def flat(name: str) -> bool:
    """Лежит на земле: рисуется под персонажами, а не по глубине."""
    n = name.lower()
    if 'здание' in n:
        return False
    return any(k in n for k in ('камешек', 'доска', 'щепка', 'кирпич', 'чурбак'))


rows = list(csv.DictReader(open(os.path.join(KIT, 'map', 'Координаты декора.csv'), encoding='utf-8-sig'), delimiter=';'))
models = {r['Номер']: r for r in csv.DictReader(open(os.path.join(KIT, 'models', 'Комплект и размеры.csv'), encoding='utf-8-sig'), delimiter=';')}

# Проходимость: 1 — можно, 0 — нельзя.
walk = Image.new('L', (W, H), 0)
draw = ImageDraw.Draw(walk)
for piece in pieces:
    if piece['id'] == '01':
        draw.polygon([(x + OX, y + OY) for x, y in FIRST_WALKABLE], fill=255)
        continue
    for poly in TILE_WALKABLE.get(piece['id'], [[(0, 0), (TILE_W, 0), (TILE_W, TILE_H), (0, TILE_H)]]):
        draw.polygon([(x + piece['x'], y + piece['y']) for x, y in poly], fill=255)

# Где стоят предметы. По умолчанию — расстановка 08.12 (только первый участок).
# С таблицей «Расстановка объектов» (Дима 09.12) — по всему полю: в ней те же
# 121 картинка, X/Y — мир. Рамка в таблице меньше картинки и прижата к её низу
# (у первого участка середина низа рамки совпадает с расстановкой 08.12),
# поэтому картинку родного размера ставим серединой низа на середину низа рамки.
by_num = {int(r['Номер']): r for r in rows}
places = []
if TABLE:
    for r in read_table(TABLE):
        num = int(re.search(r'(\d+)', r['PNG'].split('/')[-1]).group(1))
        src = by_num[num]
        sw, sh = int(src['Ширина']), int(src['Высота'])
        bx, by, bw, bh = (int(float(r[k])) for k in ('X мира, px', 'Y мира, px', 'Ширина, px', 'Высота, px'))
        places.append((num, round(bx + bw / 2 - sw / 2), by + bh - sh))
else:
    places = [(int(r['Номер']), int(r['X слева']) + OX, int(r['Y сверху']) + OY) for r in rows]

sprites = {}
decor = []
# Твёрдое (гаражи, лавки, забор…): клетку, которую оно задевает хоть на точку,
# не пускаем — иначе ноги заходят на край стены на несколько пикселей.
hard = Image.new('L', (W, H), 0)
for num, x, y in places:
    r = by_num[num]
    name = r['Название']
    w, h = int(r['Ширина']), int(r['Высота'])
    small = Image.open(os.path.join(KIT, 'map', r['Файл'])).convert('RGBA')
    file = f'd{num:03d}.webp'
    if num not in sprites:
        sprite = small
        model = models.get(r['Номер'])
        if model:
            big = Image.open(os.path.join(KIT, 'models', model['PNG'])).convert('RGBA')
            # Крупная модель годится, если пропорции те же: у плит забора в
            # «моделях» другой ракурс, для них остаётся вырезка с карты.
            if abs((big.width / big.height) / (w / h) - 1) <= 0.08:
                sprite = big.resize((w * 2, h * 2), Image.LANCZOS)
        sprite.save(os.path.join(ASSETS, file), 'WEBP', quality=82, method=6)
        sprites[num] = True
    # id — номер картинки: по нему находки берут себе вид (sprites в balance.config).
    item = {'id': num, 'name': name, 'x': x, 'y': y, 'w': w, 'h': h, 'file': file, 'flat': flat(name)}
    decor.append(item)

    rule = blocker(name)
    if rule:
        share, width = rule
        mask = small.split()[3].point(lambda a: 255 if a > 96 else 0)
        cut = Image.new('L', (w, h), 0)
        top = int(round(h * (1 - share)))
        left = int(round(w * (1 - width) / 2))
        ImageDraw.Draw(cut).rectangle([left, top, w - left - 1, h - 1], fill=255)
        solid = ImageChops.multiply(mask, cut)
        walk.paste(0, (x, y), solid)
        box = solid.getbbox()
        if width == 1.0 and box:
            # Забор и столбы — по-старому (70% клетки): проём ворот между
            # столбами всего 21 px, строгое правило его закрывает.
            if share < 1.0:
                hard.paste(255, (x, y), solid)
            # Опора предмета: кто стоит сбоку от неё, рисуется перед предметом,
            # а не за ним (иначе край гаража режет персонажа пополам).
            item['foot'] = [x + box[0], y + box[1], x + box[2], y + box[3]]

# Сетка: клетка проходима, если проходимо не меньше 70% её точек.
grid = []
for gy in range(GH):
    row = []
    for gx in range(GW):
        cell = (gx * CELL, gy * CELL, gx * CELL + CELL, gy * CELL + CELL)
        free = walk.crop(cell).histogram()[255] >= CELL * CELL * 0.7
        row.append('1' if free and not hard.crop(cell).getbbox() else '0')
    grid.append(''.join(row))

# Выходы всегда проходимы, даже если край многоугольника их задел.
for e in EXITS:
    for gy in range(e['y'] // CELL, min(GH, (e['y'] + e['h']) // CELL + 1)):
        line = list(grid[gy])
        for gx in range(e['x'] // CELL, min(GW, (e['x'] + e['w']) // CELL + 1)):
            line[gx] = '1'
        grid[gy] = ''.join(line)

# Ворота должны остаться связаны с точкой входа (узкий проём между столбами).
seen, todo = set(), [(SPAWN['x'] // CELL, SPAWN['y'] // CELL)]
while todo:
    cx, cy = todo.pop()
    if (cx, cy) in seen or not (0 <= cx < GW and 0 <= cy < GH) or grid[cy][cx] != '1':
        continue
    seen.add((cx, cy))
    todo += [(cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)]
for e in EXITS:
    if not any(e['x'] // CELL <= cx <= (e['x'] + e['w']) // CELL and e['y'] // CELL <= cy <= (e['y'] + e['h']) // CELL for cx, cy in seen):
        raise SystemExit(f"от точки входа не дойти до выхода {e['key']}")

# Фон кусками: целиком 7680×3840 браузер телефона держит плохо, а так рисуются
# только куски, которые сейчас на экране.
for old in glob.glob(os.path.join(ASSETS, 'ground*.webp')):
    os.remove(old)
tiles = []
for piece in pieces:
    file = f"ground-{piece['id']}.webp"
    Image.open(piece['path']).convert('RGB').save(os.path.join(ASSETS, file), 'WEBP', quality=80, method=6)
    tiles.append({'file': file, 'x': piece['x'], 'y': piece['y'], 'w': TILE_W, 'h': TILE_H})

# Сетка строками: 1 — можно пройти, 0 — нельзя.
base = {'w': W, 'h': H, 'cell': CELL, 'cols': GW, 'rows': GH, 'grid': grid, 'exits': EXITS, 'spawn': SPAWN}
HEAD = '// Собрано tools/art/outskirts-build.py из комплекта художника (Дима 08.12, карта v2 09.12). Руками не править.\n'


def module(data):
    return HEAD + 'export const OUTSKIRTS_MAP = ' + json.dumps(data, ensure_ascii=False, indent=1) + '\n'


open(os.path.join(BACK, 'outskirts-map.data.ts'), 'w', encoding='utf-8', newline='\n').write(module(base))
open(os.path.join(FRONT, 'outskirts-map.data.ts'), 'w', encoding='utf-8', newline='\n').write(module({**base, 'tiles': tiles, 'decor': decor}))

# Персонажи.
Image.open(find(os.path.join(KIT, 'anim'), 'М1 — ходьба')).save(os.path.join(ASSETS, 'walk-m1.webp'), 'WEBP', lossless=True, method=6)
# Боты и враги: в рост ~90 px на карте, храним вдвое крупнее под чёткие экраны.
for prefix, key in (('Б1', 'b1'), ('Б2', 'b2'), ('Б3', 'b3'), ('В1', 'v1'), ('В2', 'v2'), ('В3', 'v3')):
    im = Image.open(find(os.path.join(KIT, 'bots'), prefix)).convert('RGBA')
    height = 180
    im.resize((round(im.width * height / im.height), height), Image.LANCZOS).save(os.path.join(ASSETS, f'bot-{key}.webp'), 'WEBP', quality=85, method=6)

# Проверка глазами: поле с красной заливкой непроходимого (вдвое мельче).
check = Image.new('RGBA', (W, H), (40, 40, 40, 255))
for piece in pieces:
    check.paste(Image.open(piece['path']).convert('RGBA'), (piece['x'], piece['y']))
for d in decor:
    im = Image.open(os.path.join(ASSETS, d['file'])).convert('RGBA').resize((d['w'], d['h']))
    check.alpha_composite(im, (d['x'], d['y']))
over = Image.new('RGBA', (W, H), (0, 0, 0, 0))
dr = ImageDraw.Draw(over)
for gy, line in enumerate(grid):
    for gx, c in enumerate(line):
        if c == '0':
            dr.rectangle([gx * CELL, gy * CELL, gx * CELL + CELL - 1, gy * CELL + CELL - 1], fill=(255, 0, 0, 70))
for e in EXITS:
    dr.rectangle([e['x'], e['y'], e['x'] + e['w'], e['y'] + e['h']], outline=(255, 255, 0, 255), width=3)
dr.ellipse([SPAWN['x'] - 8, SPAWN['y'] - 8, SPAWN['x'] + 8, SPAWN['y'] + 8], fill=(0, 120, 255, 255))
check.alpha_composite(over)
out = os.path.join(V2 or KIT, 'prev')
os.makedirs(out, exist_ok=True)
check = check.convert('RGB')
if V2:
    check = check.resize((W // 2, H // 2), Image.LANCZOS)
check.save(os.path.join(out, 'walk-check.png'))
print('field', W, H, 'tiles', len(tiles), 'decor', len(decor), 'walkable cells', sum(line.count('1') for line in grid), 'of', GW * GH)
