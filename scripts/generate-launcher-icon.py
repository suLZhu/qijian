"""Render the 花笺 arched-window launcher using only the Python standard library."""
from pathlib import Path
import math, struct, zlib
root = Path(__file__).resolve().parents[1] / 'android/app/src/main/res'
bg = (253,248,242,255)
shadow = (184,157,130,255)
lit_edge = (255,253,248,255)
sage = (123,135,104,255)
sage_light = (182,188,155,255)
clear = (0,0,0,0)

# Artwork stays within Android's central 66/108 safe zone. The contours are
# a taupe recessed edge plus an offset paper highlight, not a blue fill.
segments = ((33,48,33,76),(69,48,69,76),(33,76,69,76),
            (51,30,51,76),(33,54,69,54),(66,76,79,62))
leaves = ((75.4,65.2,8.4,2.4,-.94),(76.5,72.6,6.5,2.0,-.24),
          (69.3,67.9,5.5,1.9,-2.05))
leaf_axes = [(cx,cy,a,b,math.cos(t),math.sin(t)) for cx,cy,a,b,t in leaves]

def chunk(tag,data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)

def distance_to_segment(x,y,ax,ay,bx,by):
    vx,vy=bx-ax,by-ay
    t=max(0,min(1,((x-ax)*vx+(y-ay)*vy)/(vx*vx+vy*vy)))
    return math.hypot(x-ax-t*vx,y-ay-t*vy)

def frame(x,y):
    if not (29<=x<=81 and 27<=y<=80):
        return False
    if y<=48 and abs(math.hypot(x-51,y-48)-18)<=1.6:
        return True
    return any(distance_to_segment(x,y,*seg)<=w for seg,w in zip(segments,(1.6,1.6,1.6,1.1,1.1,.85)))

def paint(x,y,background):
    for cx,cy,a,b,c,s in leaf_axes:
        dx,dy=x-cx,y-cy
        u=(dx*c+dy*s)/a
        v=(-dx*s+dy*c)/b
        if abs(u)+v*v<1:
            return sage_light if -.35<v<.12 else sage
    if frame(x,y):
        return shadow
    if frame(x+.9,y-1.1):
        return lit_edge
    # A whisper of light only in the upper pane. Adaptive foreground edges
    # remain transparent to take the launcher-supplied background color.
    if 33<x<51 and 30<y<54 and (y>=48 or math.hypot(x-51,y-48)<18):
        return (236,208,168,round(54*(y-30)/24)) if background==clear else (251,242,225,255)
    return background

def write_icon(file, size, adaptive=False, rounded=False):
    rows=[]
    for y in range(size):
        row=bytearray([0])
        for x in range(size):
            samples=[]
            for sy in range(3):
                for sx in range(3):
                    xx=(x+(sx+.5)/3)*108/size; yy=(y+(sy+.5)/3)*108/size
                    outside=rounded and (xx-54)**2+(yy-54)**2>54**2
                    samples.append(clear if outside else paint(xx,yy,clear if adaptive else bg))
            a=sum(c[3] for c in samples)
            if a:
                row.extend([round(sum(c[i]*c[3] for c in samples)/a) for i in range(3)]+[round(a/9)])
            else: row.extend(clear)
        rows.append(row)
    raw=b''.join(rows)
    data=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(raw,9))+chunk(b'IEND',b'')
    file.write_bytes(data)
for dpi,m in {'mdpi':1,'hdpi':1.5,'xhdpi':2,'xxhdpi':3,'xxxhdpi':4}.items():
    dest=root/('mipmap-'+dpi)
    write_icon(dest/'ic_launcher.png',round(48*m))
    write_icon(dest/'ic_launcher_round.png',round(48*m),rounded=True)
    write_icon(dest/'ic_launcher_foreground.png',round(108*m),adaptive=True)
(root/'drawable'/'ic_launcher_monochrome.xml').write_text('''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#00000000" android:strokeColor="#FFFFFFFF"
        android:strokeWidth="3.2" android:strokeLineCap="round" android:strokeLineJoin="round"
        android:pathData="M33,76 V48 A18,18 0,0 1,69,48 V76 Z M51,30 V76 M33,54 H69 M66,76 Q73,73 79,62"/>
    <path android:fillColor="#FFFFFFFF"
        android:pathData="M72,68 Q71,61 81,57 Q80,64 72,68 M72,73 Q77,67 83,71 Q79,75 72,73"/>
</vector>
''')
d=root/'mipmap-anydpi-v33'
d.mkdir(exist_ok=True)
xml='''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_monochrome"/>
</adaptive-icon>
'''
for name in ('ic_launcher.xml','ic_launcher_round.xml'): (d/name).write_text(xml)
