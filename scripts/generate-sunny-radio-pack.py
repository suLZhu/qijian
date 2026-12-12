#!/usr/bin/env python3
"""Refresh Sunny Sky Radio art and launcher. Optional argument is a two-band
landscape sheet, top = street, bottom = shelter. Reuses the offline pixel font."""
from PIL import Image, ImageDraw
from pathlib import Path
from io import BytesIO
import json, sys, zipfile

root=Path(__file__).resolve().parents[1]
target=root/'src/assets/rain-radio.zip' # stable on-disk ID for installed themes/backups
with zipfile.ZipFile(target) as z:
    assets={name:z.read(name) for name in z.namelist()}
pack=json.loads(assets.pop('pack.json'))
def webp(im,lossless=True):
    f=BytesIO();im.save(f,'WEBP',lossless=lossless,quality=88,method=6);return f.getvalue()
def put(key,im,lossless=True):
    assets[key+'.webp']=webp(im,lossless)
pack['name']='晴空电台'
pack['description']='雨后晴空 · 白瓷蓝、风信子紫和可爱的像素电台'
pack['tokens'].update(accent='#276895',accentSoft='#E2F3FF',accentContrast='#FFFFFF',pageBg='#F5FAFF',surface='#FCFDFF',
    surfaceElevated='#F2F4FF',card='#F3F8FF',field='#EDF5FF',ink='#202D51',muted='#52658A',line='#A6C1E3',icon='#283D68',
    iconMuted='#52688E',iconAccent='#276895',ok='#2C765F',warning='#915623',danger='#A12856',buttonPrimary='#276895',buttonPrimaryText='#FFFFFF')
pack['tokens'].update({'--'+k:v for k,v in {
    'home-page-ground':'#F5FAFF','home-letter-paper':'#F7FBFF','home-window-border':'#88ACDA','home-ink':'#202D51',
    'home-muted':'#52658A','home-dot-active':'#AC3C91','home-window-light':'#EAB85F','home-stamp-paper':'#F3F9FF',
    'home-stamp-ink':'#345D88','bubble-stitch-ai':'#4D91D1','bubble-stitch-me':'#B95A9E','divider-color':'#B8CBE6',
    'chat-paper-ground':'#F5FAFF','send-fg':'#28669B'}.items()})
pack['background']['color']='#F5FAFF'
if len(sys.argv)>1:
    source=Image.open(sys.argv[1]).convert('RGB')
    w,h=source.size
    for k,(top,bottom) in {'street':(3,h//2-3),'studio':(h//2+3,h-3)}.items():
        im=source.crop((0,top,w,bottom));im.thumbnail((760,520),Image.Resampling.LANCZOS);put('art/'+k,im,False)

def paper(seed):
    w,h=384,832
    palettes=[((230,245,255),(249,252,255),(114,168,215)),((234,244,255),(250,251,255),(125,154,218)),
              ((243,239,255),(253,251,255),(167,142,215)),((231,247,252),(249,253,255),(110,177,190)),
              ((238,240,255),(250,252,255),(141,151,217)),((232,224,255),(250,247,255),(133,116,204))]
    top,mid,accent=palettes[seed];im=Image.new('RGB',(w,h));dr=ImageDraw.Draw(im)
    for y in range(h):
        mix=(1-min(1,min(y,h-y)/130))**2
        dr.line((0,y,w,y),fill=tuple(round(a*(1-mix)+b*mix) for a,b in zip(mid,top)))
    dr.line([(0,35+seed),(29+seed*6,35+seed),(37+seed*6,27+seed),(86+seed*3,27+seed)],fill=accent,width=1)
    dr.line([(w,786-seed),(325-seed*2,786-seed),(318-seed*2,793-seed),(271+seed,793-seed)],fill=accent,width=1)
    dr.rectangle((87+seed*3,26+seed,89+seed*3,28+seed),fill=accent)
    for i in range(5):
        x=(i*19+seed*31)%98+10
        y=51+(i*9+seed*5)%34
        if seed%2:
            dr.line((x-2,y,x+2,y),fill=accent);dr.line((x,y-2,x,y+2),fill=accent)
        else:
            dr.rectangle((x,y,x+1,y+1),fill=accent)
    return im
for i,k in enumerate(['settings','chat','circle-chat','circle','phone','dream-cover']):
    put('art/'+k,paper(i))

def sat(n=24):
    im=Image.new('RGBA',(n,n));d=ImageDraw.Draw(im)
    # Pixel satellite: two lavender/blue panels and an offset mint receiver.
    d.rectangle((1,8,8,14),fill='#7D6AB6');d.rectangle((2,9,7,13),fill='#C7B4FA')
    d.rectangle((15,8,22,14),fill='#28669B');d.rectangle((16,9,21,13),fill='#93DFF7')
    for x in (4,6,18,20):d.line((x,9,x,13),fill='#6F8BC2')
    d.polygon([(8,8),(12,5),(16,9),(16,14),(13,17),(10,17),(7,14),(7,11)],fill='#2E6B8C')
    d.rectangle((9,10,14,13),fill='#A9F0E4');d.rectangle((10,14,13,15),fill='#E9FBFF')
    d.line((12,5,12,3),fill='#7657A7');d.line((12,3,15,3),fill='#7657A7');d.point((16,2),fill='#DF73B2')
    d.line((19,17,19,21),fill='#7865B4');d.line((17,19,21,19),fill='#7865B4');d.point((4,17),fill='#CA68A5')
    return im
put('art/antenna',sat())
inks=['#285D8C','#634D9A','#287C83']
for i,(name,path) in enumerate(pack['icons'].items()):
    original=Image.open(BytesIO(assets[path])).convert('RGBA')
    if name=='send':
        icon=Image.new('RGBA',(24,24));g=ImageDraw.Draw(icon)
        g.polygon([(2,10),(21,3),(16,21),(11,14)],fill='#9CE9F5',outline='#244F81',width=2)
        g.line((11,14,19,6),fill='#244F81')
    else:
        icon=Image.new('RGBA',original.size,inks[i%len(inks)])
        icon.putalpha(original.getchannel('A'))
    assets[path]=webp(icon)
def stamp(idx):
    im=Image.new('RGBA',(32,20));d=ImageDraw.Draw(im)
    shades=['#9DDDF4','#B8B6F5','#E6B2DE','#90DCCD','#BFCCFA','#C8B8EF']
    ink=['#3869AA','#5D64B3','#9861A1','#327691','#5663AA','#67539E'][idx]
    d.rectangle((0,0,31,19),fill='#E6F3FF')
    d.rectangle((1,1,30,18),fill=shades[idx])
    if idx==0:
        d.ellipse((19,2,25,8),fill='#FFE597')
        d.polygon([(3,16),(3,13),(7,13),(7,10),(13,10),(13,13),(17,13),(17,16)],fill='#FAFDFF')
    elif idx==1:
        d.rectangle((5,4,26,15),fill=ink);d.rectangle((7,5,24,9),fill='#F4FCFF')
        for x in (9,15,21):d.line((x,5,x,9),fill=ink)
        d.rectangle((7,15,10,17),fill=ink);d.rectangle((21,15,24,17),fill=ink)
        d.point((8,12),fill='#FFE38C');d.point((23,12),fill='#FFE38C')
    elif idx==2:
        d.line((4,17,27,3),fill=ink,width=2)
        for x,y in [(8,11),(15,6),(19,9),(24,4)]:
            d.rectangle((x-2,y-1,x+2,y+1),fill='#FFF1FB');d.rectangle((x-1,y-2,x+1,y+2),fill='#FFF1FB');d.point((x,y),fill='#D267AC')
    elif idx==3:
        d.polygon([(6,8),(26,4),(19,16),(15,12),(12,15),(11,11)],fill='#FEFAFF',outline=ink)
    elif idx==4:
        d.polygon([(6,11),(15,4),(25,11),(25,16),(7,16)],fill='#F7F2FF',outline=ink);d.rectangle((14,11,18,16),fill=ink)
    else:
        d.ellipse((11,3,22,14),fill='#FFE6A1');d.ellipse((16,2,23,10),fill=shades[idx])
        d.point((7,7),fill='#FFFFFF');d.point((25,11),fill='#FFFFFF')
    return im
for i,k in enumerate(['sprig','record','wildflower','airplane','cottage','cats']):put('art/stamp-'+k,stamp(i))
with zipfile.ZipFile(target,'w',compression=zipfile.ZIP_STORED) as z:
    z.writestr(zipfile.ZipInfo('pack.json'),json.dumps(pack,ensure_ascii=False,indent=2))
    for k,v in sorted(assets.items()):z.writestr(zipfile.ZipInfo(k),v)

badge=Image.new('RGB',(32,32),'#E8F4FF');dr=ImageDraw.Draw(badge)
dr.rounded_rectangle((1,1,30,30),radius=6,fill='#F4FAFF',outline='#9FBEE7')
badge.paste(sat(),(4,4),sat().getchannel('A'))
for tier,size in [('mdpi',48),('hdpi',72),('xhdpi',96),('xxhdpi',144),('xxxhdpi',192)]:
    badge.resize((size,size),Image.Resampling.NEAREST).save(root/'android/app/src/main/res'/f'mipmap-{tier}'/'ic_launcher_radio.png')
badge.resize((192,192),Image.Resampling.NEAREST).save(root/'public/brand/favicon-radio.png')
