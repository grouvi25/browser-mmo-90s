"""
Пригород: анимации персонажей из комплекта Димы 09.12 («анимация всех.zip»).

    python -I tools/art/outskirts-anim.py <папка комплекта>

В папке: М1–М3, Ж1–Ж3 (ходьба и «Добыча и сбор»), Б1–Б3, В1–В3 (ходьба)
и «Параметры кадров.json». Ходьба — 4×4 кадра 96×96, строки вниз, влево,
вправо, вверх, точка у ног 48,82. Добыча — 4×3 кадра 128×128, строки топор,
кирка, подбор с земли, смотрит вниз-вправо, точка у ног 64,107.

Пишет frontend/src/pages/outskirts/assets/:
  walk-m1..m3, walk-w1..w3   игроки (ж — w)
  walk-b1..b3, walk-v1..v3   боты и враги
  act-m1..m3, act-w1..w3     добыча
Листы без пересжатия (lossless): пиксель-арт мылится от сжатия.
"""
import json
import os
import sys

from PIL import Image

KIT = sys.argv[1]
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ASSETS = os.path.join(ROOT, 'frontend', 'src', 'pages', 'outskirts', 'assets')
KEY = {'М': 'm', 'Ж': 'w', 'Б': 'b', 'В': 'v'}

params = json.load(open(os.path.join(KIT, 'Параметры кадров.json'), encoding='utf-8'))['roles']
for role, p in params.items():
    key = KEY[role[0]] + role[1:]
    walk = p['walk']
    assert walk['frameSize'] == [96, 96] and walk['anchor'] == [48, 82] and walk['rows'] == ['down', 'left', 'right', 'up'], role
    sheet = Image.open(os.path.join(KIT, role, walk['image'])).convert('RGBA')
    assert sheet.size == (384, 384), (role, sheet.size)
    sheet.save(os.path.join(ASSETS, f'walk-{key}.webp'), 'WEBP', lossless=True, method=6)
    act = p.get('actions')
    if act:
        assert act['frameSize'] == [128, 128] and act['anchor'] == [64, 107] and act['rows'] == ['axe', 'pickaxe', 'pickup'], role
        sheet = Image.open(os.path.join(KIT, role, act['image'])).convert('RGBA')
        assert sheet.size == (512, 384), (role, sheet.size)
        sheet.save(os.path.join(ASSETS, f'act-{key}.webp'), 'WEBP', lossless=True, method=6)
    print(role, '->', key, 'ходьба' + (' + добыча' if act else ''))
