# 生成插件图标：圆角方形品牌绿背景 + 白色 B 字母（BOSS 的 B）。
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, 'icons')

BG_TOP = (0, 169, 131)     # --brand #00a983
BG_BOTTOM = (8, 119, 101)  # --brand-dark #087765


def rounded_gradient(size, radius_ratio=0.22):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    # 竖向渐变背景
    grad = Image.new('RGBA', (size, size))
    px = grad.load()
    for y in range(size):
        t = y / max(1, size - 1)
        r = int(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t)
        g = int(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t)
        b = int(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t)
        for x in range(size):
            px[x, y] = (r, g, b, 255)
    # 圆角蒙版
    mask = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(mask)
    radius = int(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)
    return img


def draw_b(img):
    size = img.size[0]
    d = ImageDraw.Draw(img)
    # 依次尝试系统粗体字体；都不行则手绘路径
    candidates = [
        r'C:\Windows\Fonts\arialbd.ttf',
        r'C:\Windows\Fonts\seguisb.ttf',
        r'C:\Windows\Fonts\msyhbd.ttc',
        r'C:\Windows\Fonts\arial.ttf',
    ]
    font_size = int(size * 0.72)
    for path in candidates:
        if not os.path.exists(path):
            continue
        try:
            font = ImageFont.truetype(path, font_size)
            bbox = d.textbbox((0, 0), 'B', font=font)
            w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
            x = (size - w) / 2 - bbox[0]
            y = (size - h) / 2 - bbox[1]
            d.text((x, y), 'B', font=font, fill=(255, 255, 255, 255))
            return img
        except OSError:
            continue
    # 兜底：手绘 B（两个半圆 + 竖杠）
    stroke = max(2, size // 10)
    x0, y0 = size * 0.32, size * 0.22
    x1, y1 = size * 0.68, size * 0.78
    d.line([x0, y0, x0, y1], fill='white', width=stroke)
    d.arc([x0 - stroke // 2, y0 - stroke // 2, x1 + size * 0.08, (y0 + y1) / 2 + stroke // 2],
          start=-90, end=90, fill='white', width=stroke)
    d.arc([x0 - stroke // 2, (y0 + y1) / 2 - stroke // 2, x1 + size * 0.10, y1 + stroke // 2],
          start=-90, end=90, fill='white', width=stroke)
    return img


for name, px in [('icon16.png', 16), ('icon48.png', 48), ('icon128.png', 128)]:
    icon = rounded_gradient(px)
    icon = draw_b(icon)
    icon.save(os.path.join(ICONS, name))
    print('saved', name, px)
