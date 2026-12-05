# アイコン画像を作る（黒い角丸に白い虫めがね＋赤い点）
# 使い方: python tools/make_icons.py
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([16, 16, S - 16, S - 16], radius=110, fill=(26, 26, 26, 255))

# 虫めがね
cx, cy, r = 220, 220, 110
d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(255, 255, 255, 255), width=44)
d.line([(cx + 82, cy + 82), (400, 400)], fill=(255, 255, 255, 255), width=56)
d.ellipse([400 - 28, 400 - 28, 400 + 28, 400 + 28], fill=(255, 255, 255, 255))

# リアルタイムの赤い点
d.ellipse([360, 70, 450, 160], fill=(224, 36, 94, 255))

for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(OUT / f"icon{size}.png")
print("icons/ に書き出しました")
