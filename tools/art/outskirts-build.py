"""
Пригород (Дима 08.12): собирает ассеты и карту проходимости из комплекта художника.

    python -I tools/art/outskirts-build.py <папка комплекта>

В папке комплекта: map/ (фон, Декор, «Координаты декора.csv»), models/ (те же
предметы крупно), anim/ (лист ходьбы), bots/ (боты и враги).

Пишет:
  frontend/src/pages/outskirts/assets/*.webp   фон, предметы, ходьба, боты
  frontend/src/pages/outskirts/outskirts-map.data.ts
  backend/src/modules/outskirts/outskirts-map.data.ts  (та же карта без картинок)

Где нельзя ходить, считается по самим предметам: у забора весь силуэт, у
гаража и здания нижняя часть, у дерева ствол, мелочь на земле не мешает.
Край оврага задан многоугольником WALKABLE ниже: цвет оврага на фоне почти
не отличается от травы, по цвету его не отделить.
"""
import csv
import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw

KIT = sys.argv[1]
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FRONT = os.path.join(ROOT, 'frontend', 'src', 'pages', 'outskirts')
BACK = os.path.join(ROOT, 'backend', 'src', 'modules', 'outskirts')
ASSETS = os.path.join(FRONT, 'assets')
os.makedirs(ASSETS, exist_ok=True)
os.makedirs(BACK, exist_ok=True)

W, H = 2560, 1280
CELL = 16
GW, GH = W // CELL, H // CELL

# Где можно ходить: всё внутри многоугольника, дальше овраг (по сетке 100 px на фоне).
WALKABLE = [
    (0, 0), (2370, 0), (2380, 300), (2360, 420), (2330, 550), (2300, 650), (2280, 780),
    (2285, 900), (2290, 990), (2240, 1035), (1900, 1060), (1440, 1065), (960, 1090),
    (480, 1105), (0, 1095),
]
# Выход в город один — ворота, через которые вошёл (Дима 08.12: «возвращение
# в город там же, откуда вышли»). Дорога у верхнего края просто упирается в край.
EXITS = [
    {'key': 'west', 'x': 0, 'y': 540, 'w': 40, 'h': 140, 'to': '/'},
]
# Куда ставим игрока при входе: на дорогу за воротами.
SPAWN = {'x': 230, 'y': 620}


def find(folder, prefix):
    for name in os.listdir(folder):
        if name.startswith(prefix):
            return os.path.join(folder, name)
    raise SystemExit(f'нет файла {prefix} в {folder}')


def blocker(name: str):
    """Какая часть силуэта мешает пройти: (доля снизу, доля ширины по центру) или None."""
    n = name.lower()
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
    if 'берёза' in n or 'дерево' in n:
        return (0.06, 0.3)
    if 'куст' in n:
        return (0.28, 0.8)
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
ImageDraw.Draw(walk).polygon(WALKABLE, fill=255)

decor = []
for r in rows:
    num = r['Номер']
    name = r['Название']
    x, y, w, h = (int(r[k]) for k in ('X слева', 'Y сверху', 'Ширина', 'Высота'))
    small = Image.open(os.path.join(KIT, 'map', r['Файл'])).convert('RGBA')
    sprite = small
    model = models.get(num)
    if model:
        big = Image.open(os.path.join(KIT, 'models', model['PNG'])).convert('RGBA')
        # Крупная модель годится, если пропорции те же: у плит забора в
        # «моделях» другой ракурс, для них остаётся вырезка с карты.
        if abs((big.width / big.height) / (w / h) - 1) <= 0.08:
            sprite = big.resize((w * 2, h * 2), Image.LANCZOS)
    file = f'd{int(num):03d}.webp'
    sprite.save(os.path.join(ASSETS, file), 'WEBP', quality=82, method=6)
    decor.append({'id': int(num), 'name': name, 'x': x, 'y': y, 'w': w, 'h': h, 'file': file, 'flat': flat(name)})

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

# Сетка: клетка проходима, если проходимо не меньше 70% её точек.
grid = []
for gy in range(GH):
    row = []
    for gx in range(GW):
        box = walk.crop((gx * CELL, gy * CELL, gx * CELL + CELL, gy * CELL + CELL))
        hist = box.histogram()
        row.append('1' if hist[255] >= CELL * CELL * 0.7 else '0')
    grid.append(''.join(row))

# Выходы всегда проходимы, даже если край многоугольника их задел.
for e in EXITS:
    for gy in range(e['y'] // CELL, min(GH, (e['y'] + e['h']) // CELL + 1)):
        line = list(grid[gy])
        for gx in range(e['x'] // CELL, min(GW, (e['x'] + e['w']) // CELL + 1)):
            line[gx] = '1'
        grid[gy] = ''.join(line)

# Сетка строками по 160 знаков: 1 — можно пройти, 0 — нельзя.
base = {'w': W, 'h': H, 'cell': CELL, 'cols': GW, 'rows': GH, 'grid': grid, 'exits': EXITS, 'spawn': SPAWN}
HEAD = '// Собрано tools/art/outskirts-build.py из комплекта художника (Дима 08.12). Руками не править.\n'


def module(data):
    return HEAD + 'export const OUTSKIRTS_MAP = ' + json.dumps(data, ensure_ascii=False, indent=1) + '\n'


open(os.path.join(BACK, 'outskirts-map.data.ts'), 'w', encoding='utf-8', newline='\n').write(module(base))
open(os.path.join(FRONT, 'outskirts-map.data.ts'), 'w', encoding='utf-8', newline='\n').write(module({**base, 'decor': decor}))

# Фон и персонажи.
Image.open(find(os.path.join(KIT, 'map'), 'Карта без')).convert('RGB').save(os.path.join(ASSETS, 'ground.webp'), 'WEBP', quality=80, method=6)
Image.open(find(os.path.join(KIT, 'anim'), 'М1 — ходьба')).save(os.path.join(ASSETS, 'walk-m1.webp'), 'WEBP', lossless=True, method=6)
# Боты и враги: в рост ~90 px на карте, храним вдвое крупнее под чёткие экраны.
for prefix, key in (('Б1', 'b1'), ('Б2', 'b2'), ('Б3', 'b3'), ('В1', 'v1'), ('В2', 'v2'), ('В3', 'v3')):
    im = Image.open(find(os.path.join(KIT, 'bots'), prefix)).convert('RGBA')
    height = 180
    im.resize((round(im.width * height / im.height), height), Image.LANCZOS).save(os.path.join(ASSETS, f'bot-{key}.webp'), 'WEBP', quality=85, method=6)

# Проверка глазами: карта с красной заливкой непроходимого.
check = Image.open(find(os.path.join(KIT, 'map'), 'Карта без')).convert('RGBA')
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
check.convert('RGB').save(os.path.join(KIT, 'prev', 'walk-check.png'))
print('decor', len(decor), 'walkable cells', sum(line.count('1') for line in grid), 'of', GW * GH)
