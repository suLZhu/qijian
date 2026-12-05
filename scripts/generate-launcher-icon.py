"""Package the approved 花笺 illustration as Android launcher resources.

Run npm run android:assets with Python Pillow installed. The square master
is a crop of the approved concept: no title, divider or in-app sample art.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps

repo = Path(__file__).resolve().parents[1]
root = repo / 'android/app/src/main/res'
master = Image.open(repo / 'brand/masters/flower-notes-launcher.webp').convert('RGB')
assert master.size == (480, 480)
lanczos = Image.Resampling.LANCZOS

# Legacy launchers use the square directly. Adaptive launchers show roughly
# the middle 72 of 108 dp. Extend the same paper beyond the mask by mirroring
# the outer margins so alternate masks and launcher animation reveal no seam.
def adaptive_paper():
    size = master.width
    sheet = Image.new('RGB', (size * 3, size * 3))
    for row in range(3):
        for col in range(3):
            tile = master if col == 1 else ImageOps.mirror(master)
            if row != 1:
                tile = ImageOps.flip(tile)
            sheet.paste(tile, (col * size, row * size))
    margin = size // 4
    return sheet.crop((size - margin, size - margin, 2 * size + margin, 2 * size + margin))

def circle_art(size):
    # Supersampled mask avoids jagged legacy round-icon edges.
    n = size * 4
    mask = Image.new('L', (n,n))
    ImageDraw.Draw(mask).ellipse((0,0,n-1,n-1),fill=255)
    icon = master.resize((size,size), lanczos).convert('RGBA')
    icon.putalpha(mask.resize((size,size), lanczos))
    return icon

adaptive = adaptive_paper()
for dpi, m in {'mdpi':1,'hdpi':1.5,'xhdpi':2,'xxhdpi':3,'xxxhdpi':4}.items():
    dest = root / ('mipmap-' + dpi)
    legacy = round(48*m)
    foreground = round(108*m)
    master.resize((legacy, legacy), lanczos).quantize(colors=112).save(dest / 'ic_launcher.png', optimize=True)
    circle_art(legacy).quantize(colors=192).save(dest / 'ic_launcher_round.png', optimize=True)
    adaptive.resize((foreground, foreground), lanczos).quantize(colors=112).save(dest / 'ic_launcher_foreground.png', optimize=True)
