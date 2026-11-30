"""Generate high-contrast Android launcher icons without external dependencies."""
from pathlib import Path
import math, struct, zlib
root = Path(__file__).resolve().parents[1] / 'android/app/src/main/res'
bg = (253,248,242,255)
ink = (81,68,109,255)
clear = (0,0,0,0)
def chunk(tag,data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)
def is_house(x,y):
    # Thick roof lines and solid walls, with a doorway cut out.
    def segment(ax,ay,bx,by):
        t=max(0,min(1,((x-ax)*(bx-ax)+(y-ay)*(by-ay))/((bx-ax)**2+(by-ay)**2)))
        return math.hypot(x-(ax+t*(bx-ax)),y-(ay+t*(by-ay))) <= 3.5
    roof=segment(31,51,54,31) or segment(54,31,77,51)
    body=37<=x<=71 and 48<=y<=76 and not (50<=x<=58 and y>=59)
    return roof or body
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
                    samples.append(clear if outside else ink if is_house(xx,yy) else clear if adaptive else bg)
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
    <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd"
        android:pathData="M54,27 L81,50 L77,55 L74,52 L74,76 L58,76 L58,59 L50,59 L50,76 L34,76 L34,52 L31,55 L27,50 Z"/>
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
