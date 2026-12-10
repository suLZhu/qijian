"""Compose standalone artwork from the built-in wax drawings; no runtime masks."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED
import json
import math
import random

import numpy as np
from PIL import Image, ImageDraw

PACK = Path(__file__).resolve().parents[1] / "src/assets/crayon-scrapbook.zip"
W, H = 786, 240
BLUE, RED, GOLD, GREEN = (74, 118, 163), (188, 102, 76), (200, 146, 60), (116, 137, 97)

with ZipFile(PACK) as z:
    entries = {n: z.read(n) for n in z.namelist() if not n.startswith("assets/page-print-")}
manifest = json.loads(entries['pack.json'])
tokens = manifest['tokens']


def webp(image):
    out = BytesIO()
    image.save(out, "WEBP", quality=80, alpha_quality=63, method=4)
    return out.getvalue()


def wax(im, color, draw, seed, strength=0.74):
    mask = Image.new("L", im.size)
    draw(ImageDraw.Draw(mask))
    rng = np.random.default_rng(seed)
    grain = np.where(rng.random((im.height, im.width)) > .34, rng.uniform(.45, 1, (im.height, im.width)), 0)
    layer = Image.new("RGBA", im.size, color)
    layer.putalpha(Image.fromarray((np.asarray(mask) * grain * strength).astype("uint8")))
    im.alpha_composite(layer)


def motif(data):
    src = Image.open(BytesIO(data)).convert("RGB")
    rgb = np.asarray(src, dtype=float)
    ground = np.median(rgb.reshape(-1, 3), axis=0)
    delta = rgb - ground
    mag = np.max(np.abs(delta), axis=2)
    alpha = np.minimum(1, np.maximum(0, (mag - 12) / 100))
    selected = mag > 25
    if not selected.any():
        return None
    yy, xx = np.where(selected)
    color = np.clip(ground + delta / np.maximum(alpha[:, :, None], .06), 0, 255)
    rgba = np.dstack((color, alpha * 255)).astype("uint8")
    return Image.fromarray(rgba).crop((max(0, xx.min()-3), max(0, yy.min()-3), min(src.width, xx.max()+4), min(src.height, yy.max()+4)))


def bezier(points, n=72):
    return [tuple(sum(math.comb(3, i) * (1-t)**(3-i) * t**i * p[j] for i, p in enumerate(points)) for j in (0, 1))
            for t in (k/n for k in range(n+1))]


def cross(d, x, y, size):
    d.line((x-size, y+2, x+size, y-2), fill=255, width=4)
    d.line((x+2, y-size, x-2, y+size), fill=255, width=4)


def header(slot, figure):
    rng = random.Random(slot)
    im = Image.new('RGBA', (W, H))
    left = slot != 'circle' and rng.choice([True, False])
    def trail(d):
        path = bezier([(-52,199),(178,24),(357,60),(257,160)]) + bezier([(257,160),(71,279),(55,105),(436,51)])
        d.line(path, fill=255, width=6, joint="curve")
        d.line(bezier([(-26,197),(48,156),(141,129),(166,125)]), fill=215, width=3)
    wax(im, BLUE if slot == 'circle' else rng.choice([BLUE, GREEN, RED]), trail, 104, .62)
    wax(im, GOLD, lambda d: (cross(d,218,57,16),cross(d,337,26,8)), 112)
    wax(im, RED, lambda d: cross(d,124,72,8), 124)
    if left:
        im = im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    if figure:
        scale = min((425 if slot == 'circle' else 350)/figure.width, 213/figure.height)
        figure = figure.resize((round(figure.width*scale), round(figure.height*scale)), Image.Resampling.LANCZOS)
        im.alpha_composite(figure, ((255-figure.width//2 if left else 600-figure.width//2), (H-figure.height)//2))
    return im



def settings_header(slot, figure):
    """Three distinct zones in the original short toolbar: back, arc, motif."""
    height = 108
    im = Image.new('RGBA', (W, height))
    def trail(d):
        path = bezier([(-40,84),(128,17),(347,8),(445,13)])
        loop = bezier([(13,80),(148,36),(326,20),(281,56)]) + bezier([(281,56),(210,111),(81,83),(208,46)])
        d.line(path, fill=238, width=4, joint="curve")
        d.line(loop, fill=195, width=4, joint="curve")
    wax(im, GREEN if slot in ('settings','appearance','appearance-global') else random.Random(slot).choice([BLUE,GREEN,RED]), trail, 104, .59)
    wax(im, GOLD, lambda d: (cross(d,201,19,7),cross(d,326,29,5)), 112, .64)
    wax(im, RED, lambda d: cross(d,121,27,5), 124, .62)
    if figure:
        scale = min(245/figure.width, 100/figure.height)
        figure = figure.resize((round(figure.width*scale),round(figure.height*scale)), Image.Resampling.LANCZOS)
        im.alpha_composite(figure,(601-figure.width//2,(height-figure.height)//2))
    return im


def footer(slot):
    """Fresh lower-edge motifs; light enough to sit under a real scrollport."""
    rng = random.Random('footer:' + slot)
    w, h = 560, 126
    im = Image.new('RGBA', (w, h))
    tone, second = rng.sample([BLUE, RED, GOLD, GREEN], 2)
    x = rng.randint(105, 173)
    family = ({
        'home':'dune', 'chat':'leaf', 'circle-chat':'spark', 'moments':'post',
        'phone':'wave', 'phone-app':'spark', 'phone-call':'wave', 'phone-mood':'spark',
        'album':'dune', 'memory':'leaf', 'dream':'moon', 'profile':'leaf',
        'appearance':'thread', 'appearance-global':'thread', 'appearance-assistant':'leaf',
    }).get(slot, rng.choice(['wave','leaf','post','moon','thread','spark','dune']))
    def line(d, pts, weight=3):
        d.line(pts, fill=230, width=weight, joint="curve")
    def base(d):
        line(d,bezier([(-15,109),(146,36),(322,143),(571,52)]))
        line(d,bezier([(328,112),(391,107),(483,84),(536,72)]),2)
    def drawing(d):
        if family=='leaf':
            line(d,[(x-29,90),(x+26,23)])
            for dx,y in [(-12,76),(5,57),(18,39)]:
                d.ellipse((x+dx-21,y-13,x+dx+5,y-1),outline=230,width=3)
                d.ellipse((x+dx+1,y-9,x+dx+23,y+1),outline=230,width=3)
        elif family=='moon':
            line(d,bezier([(x+20,19),(x-37,21),(x-40,95),(x+27,78)]),5)
            line(d,bezier([(x+27,78),(x-2,76),(x-16,41),(x+20,19)]),3)
        elif family=='post':
            line(d,[(x-40,38),(x+39,38),(x+39,82),(x-40,82),(x-40,38),(x,65),(x+39,38)],4)
            line(d,[(x-40,82),(x-12,58)],2)
        elif family=='thread':
            for off in (-27,17):
                d.ellipse((x+off-9,43,x+off+31,82),outline=230,width=3)
                d.ellipse((x+off+2,54,x+off+20,70),outline=230,width=3)
            line(d,bezier([(x+47,67),(x+72,42),(x+83,92),(x+114,64)]))
        elif family=='spark':
            for dx,dy,n in [(-25,62,16),(14,31,10),(33,75,7)]:
                cross(d,x+dx,dy,n)
        elif family=='dune':
            line(d,[(x-53,75),(x-14,33),(x+8,57),(x+28,41),(x+64,73)],4)
            d.ellipse((x+15,13,x+39,34),outline=230,width=3)
        else:
            for i,y in enumerate([60,73,85]):
                line(d,bezier([(x-48+i*6,y),(x-8,y-27),(x+17,y+17),(x+48+i*5,y-5)]),3)
    wax(im,second,base,81,.47)
    wax(im,tone,drawing,82,.75)
    wax(im,GOLD,lambda d:(cross(d,308,rng.randint(30,55),8),cross(d,437,55,5)),83,.62)
    if rng.choice([True,False]):
        im=im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    return im

sources = {name.removeprefix("assets/wax-").removesuffix(".webp"): name
           for name in entries if name.startswith("assets/wax-") and name.endswith(".webp")}
for slot, name in sorted(sources.items()):
    data = entries[name]
    art = f"assets/page-print-{slot}.webp"
    is_settings = slot not in {'home','chat','circle','circle-chat','moments','phone','phone-app','phone-call','phone-mood','album','memory','dream','profile','dialog','settings'}
    print_image = (settings_header if is_settings or slot=='circle' else header)(slot, motif(data))
    if not is_settings and slot != 'circle':
        print_image = print_image.resize((640, 195), Image.Resampling.LANCZOS)
    entries[art] = webp(print_image)
    tokens[f"--page-header-art-{slot}"] = f"url({art})"
    if slot not in ('circle','dialog'):
        foot = f"assets/page-print-foot-{slot}.webp"
        entries[foot] = webp(footer(slot))
        tokens[f"--page-footer-art-{slot}"] = f"url({foot})"
    # The drawing moved to the top. Preserve each paper's tint, but don't
    # stamp the same thing beneath the form, chat composer or phone dock.
    if slot not in ('home', 'dialog'):
        source = Image.open(BytesIO(data)).convert("RGB")
        ground = tuple(np.median(np.array(source).reshape(-1, 3), axis=0).astype('uint8'))
        paper = f"assets/page-print-ground-{slot}.webp"
        entries[paper] = webp(Image.new("RGB", (8, 8), ground))
        tokens[f"--paper-{slot}"] = f"url({paper})"
tokens['--page-header-art'] = tokens['--page-header-art-settings']
tokens['--page-footer-art'] = tokens['--page-footer-art-settings']
tokens['--page-header-height'] = '114px'
tokens['--settings-banner-art'] = 'none'

kite = Image.new("RGBA", (W, H))
tip, lft, rgt, tail, mid = (158,12),(66,106),(255,85),(182,195),(165,96)
for seed, tone, polygon in [
    (30,GOLD,[tip,lft,mid]),(31,RED,[tip,mid,rgt]),(32,BLUE,[mid,rgt,tail]),(33,RED,[lft,mid,tail]),
]:
    wax(kite,tone,lambda d:d.polygon(polygon,fill=247),seed)
wax(kite,GREEN,lambda d:d.line([tip,lft,tail,rgt,tip,tail],fill=224,width=3),40)
def kite_tail(d):
    d.line(bezier([tail,(333,285),(394,124),(321,179)]) + bezier([(321,179),(258,230),(621,245),(819,153)]),fill=255,width=5)
    d.line(bezier([(550,91),(574,61),(591,70),(603,75)]) + bezier([(603,75),(620,39),(648,70),(657,74)]) + bezier([(657,74),(676,70),(685,83),(693,92)]),fill=220,width=5)
wax(kite,BLUE,kite_tail,51,.7)
wax(kite,GOLD,lambda d:(cross(d,452,49,13),cross(d,741,131,8),cross(d,289,75,9),d.polygon([(486,201),(470,186),(470,213),(486,202),(502,189),(502,214)],fill=255)),52)
entries['assets/page-print-circle-foot.webp'] = webp(kite)
tokens['--page-footer-art-circle'] = 'url(assets/page-print-circle-foot.webp)'
entries['pack.json'] = (json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode()
with ZipFile(PACK, 'w', compression=ZIP_STORED) as z:
    for name, data in entries.items():
        z.writestr(name, data)
