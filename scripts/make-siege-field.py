# Поле осады Дома бригад «ПБ 3» (Дима 29.11): фон из макета с той же сеткой 10×10,
# что у основного поля. Клетки берём из designer-battle-grid.ts (сняты с
# «ПБ основа.psd»), поэтому соседство и ходы на сервере не меняются.
# Запуск: python scripts/make-siege-field.py frontend/src/shared/lib/designer-battle-grid.ts "ПБ 3.jpg" frontend/src/shared/assets/battle/siege-field 6.5
import re, sys
from PIL import Image, ImageDraw

GRID = sys.argv[1]
SRC = sys.argv[2]
OUT = sys.argv[3]
W, H = 3280, 1798
SS = 2  # рисуем линии в два раза крупнее и уменьшаем: ровные края
GROW = float(sys.argv[4]) if len(sys.argv) > 4 else 3.0

text = open(GRID, encoding='utf-8').read()
cells = []
for m in re.finditer(r"left: ([\d.]+), top: ([\d.]+), width: ([\d.]+), height: ([\d.]+), polygon: 'polygon\(([^)]*)\)'", text):
    left, top, w, h = map(float, m.groups()[:4])
    pts = []
    for pair in m.group(5).split(','):
        px, py = pair.strip().split()
        pts.append(((left + w * float(px[:-1]) / 100) / 100 * W, (top + h * float(py[:-1]) / 100) / 100 * H))
    cells.append(pts)
assert len(cells) == 100, len(cells)

src = Image.open(SRC).convert('RGB')
scale = max(W / src.width, H / src.height)
big = src.resize((round(src.width * scale), round(src.height * scale)), Image.LANCZOS)
x0, y0 = (big.width - W) // 2, (big.height - H) // 2
field = big.crop((x0, y0, x0 + W, y0 + H))

dark = Image.new('L', (W * SS, H * SS), 0)
light = Image.new('L', (W * SS, H * SS), 0)
dd, ld = ImageDraw.Draw(dark), ImageDraw.Draw(light)
for pts in cells:
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    # Многоугольники сняты заливкой внутри нарисованных линий: раздвигаем
    # на полтолщины линии, чтобы у соседей получилась одна общая черта.
    grown = []
    for x, y in pts:
        dx, dy = x - cx, y - cy
        d = (dx * dx + dy * dy) ** 0.5 or 1
        grown.append(((x + dx / d * GROW) * SS, (y + dy / d * GROW) * SS))
    # Поле пёстрое (снег и грязь): светлая черта с тёмной окантовкой видна везде.
    dd.line(grown + [grown[0]], fill=255, width=6 * SS, joint='curve')
    ld.line(grown + [grown[0]], fill=255, width=2 * SS, joint='curve')
for layer, color, alpha in ((dark, (22, 18, 16), 0.7), (light, (246, 240, 226), 0.9)):
    mask = layer.resize((W, H), Image.LANCZOS).point(lambda v, a=alpha: int(v * a))
    field.paste(Image.new('RGB', (W, H), color), (0, 0), mask)

field.save(OUT + '@2x.webp', 'WEBP', quality=86, method=6)
field.resize((W // 2, H // 2), Image.LANCZOS).save(OUT + '.webp', 'WEBP', quality=86, method=6)
print('ok', field.size)
