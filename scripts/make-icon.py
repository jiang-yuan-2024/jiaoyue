#!/usr/bin/env python3
"""生成应用图标 build/icon.png（512x512）。

画面：暖纸色圆角书封 + 深蓝书脊与宋体「校」字 + 朱红「阅」印，
与软件界面的纸色/深蓝/朱红印三色一致。依赖 Pillow 与 Noto Serif CJK。
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build" / "icon.png"
SERIF_BOLD = "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc"

PAPER_TOP = (249, 244, 233)
PAPER_BOTTOM = (232, 220, 197)
NAVY = (28, 47, 79)
RED = (176, 58, 44)
INK = (251, 243, 227)


def sc_index(path: str) -> int:
    """在 TTC 集合中定位简体中文（SC）字形。"""
    for index in range(8):
        try:
            name = ImageFont.truetype(path, 40, index=index).getname()[0]
        except OSError:
            break
        if name.endswith(" SC"):
            return index
    return 0


def hex_to_rgb(color):
    return color[:3]


def build(size: int = 512) -> Image.Image:
    s = 2  # 2 倍超采样后缩小，边缘更平滑
    S = size * s
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 1. 圆角书封底：竖向暖纸渐变
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((22 * s, 22 * s, 490 * s, 490 * s), radius=104 * s, fill=255)
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / (S - 1)
        r = round(PAPER_TOP[0] + (PAPER_BOTTOM[0] - PAPER_TOP[0]) * t)
        g = round(PAPER_TOP[1] + (PAPER_BOTTOM[1] - PAPER_TOP[1]) * t)
        b = round(PAPER_TOP[2] + (PAPER_BOTTOM[2] - PAPER_TOP[2]) * t)
        gd.line([(0, y), (S, y)], fill=(r, g, b, 255))
    img.paste(grad, (0, 0), mask)

    draw = ImageDraw.Draw(img)
    # 2. 书封描边
    draw.rounded_rectangle(
        (22 * s, 22 * s, 490 * s, 490 * s), radius=104 * s, outline=(201, 184, 152, 255), width=5 * s
    )
    # 3. 左侧深蓝书脊（顶部与底部留白，像精装书的脊）
    draw.rounded_rectangle((70 * s, 108 * s, 112 * s, 404 * s), radius=16 * s, fill=NAVY)
    # 书脊上两道纸色装订线
    for ty in (150, 362):
        draw.rounded_rectangle((82 * s, ty * s, 100 * s, (ty + 8) * s), radius=4 * s, fill=(243, 236, 221, 230))

    # 4. 宋体大字「校」
    idx = sc_index(SERIF_BOLD)
    font_big = ImageFont.truetype(SERIF_BOLD, 226 * s, index=idx)
    draw.text((242 * s, 247 * s), "校", font=font_big, fill=NAVY, anchor="mm")

    # 5. 右下朱红方印「阅」
    seal_box = (332 * s, 336 * s, 458 * s, 462 * s)
    draw.rounded_rectangle(seal_box, radius=20 * s, fill=RED)
    draw.rounded_rectangle(
        ((332 + 9) * s, (336 + 9) * s, (458 - 9) * s, (462 - 9) * s),
        radius=13 * s,
        outline=INK,
        width=3 * s,
    )
    font_seal = ImageFont.truetype(SERIF_BOLD, 80 * s, index=idx)
    draw.text((395 * s, 398 * s), "阅", font=font_seal, fill=INK, anchor="mm")

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    icon = build(512)
    icon.save(OUT)
    print(f"saved {OUT} ({icon.size[0]}x{icon.size[1]})")


if __name__ == "__main__":
    main()
