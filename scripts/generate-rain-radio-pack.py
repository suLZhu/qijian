#!/usr/bin/env python3
# Package raster artwork, semantic icon sprites and the offline display font.
from PIL import Image,ImageDraw,ImageFont
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from pathlib import Path
import argparse,io,json,subprocess,zipfile
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('artwork',type=Path,nargs='?',help='Directory with the original home.png (two columns) and page.png (3x2) artwork sheets')
parser.add_argument('--noto',type=Path,default=Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'))
parser.add_argument('--font-license',type=Path,default=Path('/usr/share/doc/fonts-noto-cjk/copyright'))
args=parser.parse_args()
root=Path(__file__).resolve().parent.parent
d=args.artwork
data=json.loads(subprocess.check_output(['node','--input-type=module','-e',"import * as t from './src/themePack.mjs';console.log(JSON.stringify({icons:t.PACK_ICON_KEYS,slots:t.PAGE_HEADER_ART_KEYS.slice(1).map(s=>s.slice(16))}))"],text=True,cwd=root))
def enc(im,fmt='WEBP',**kw):
 out=io.BytesIO(); im.save(out,fmt,**kw); return out.getvalue()
target_pack=root/'src/assets/rain-radio.zip'
resources={}
if not d:
 # Refresh UI assets without recompressing or requiring original artwork.
 with zipfile.ZipFile(target_pack) as z:
  resources={name:z.read(name) for name in z.namelist()}
 base_pack=json.loads(resources.pop('pack.json'))
else:
 sheets={k:Image.open(d/(k+'.png')).convert('RGB') for k in ['home','page']}
def art(name,im,size=None):
 if size: im.thumbnail(size,Image.Resampling.LANCZOS)
 path=f'art/{name}.webp';resources[path]=enc(im,quality=83,method=6)
 return 'url('+path+')'
def tile(k,i,rows,cols):
 im=sheets[k];w,h=im.size;x=i%cols;y=i//cols
 return im.crop((w*x//cols,h*y//rows,w*(x+1)//cols,h*(y+1)//rows))
artNames=['chat','circle-chat','settings','circle','phone','dream-cover']
if d:
 scene={name:art(name,tile('page',i,2,3)) for i,name in enumerate(artNames)}
 home={k:art(k,tile('home',i,1,2),(680,880)) for i,k in enumerate(['studio','street'])}
def antenna(n=24):
 im=Image.new('RGBA',(n,n)); dr=ImageDraw.Draw(im)
 # pixel mast, three radio waves, purple signal dot
 for pts,width,col in [([(12,19),(12,10)],2,'#52C8FF'), ([(8,20),(16,20)],2,'#52C8FF'), ([(7,7),(5,9),(5,13),(7,15)],1,'#52C8FF'), ([(17,7),(19,9),(19,13),(17,15)],1,'#9D5CFF'), ([(4,4),(2,7),(2,15),(4,18)],1,'#52C8FF'), ([(20,4),(22,7),(22,15),(20,18)],1,'#9D5CFF')]:
  dr.line(pts,fill=col,width=width)
 dr.rectangle((10,8,13,11),fill='#B588FF')
 return im
resources['art/antenna.webp']=enc(antenna(),lossless=True)
aliases={'world':'book','mcp':'plug','skill':'sparkles','assistant':'user','models':'database','appearance':'palette','workspace':'folder','system':'shield','check-check':'check','circle-chat':'chat','smartphone':'phone','moments':'camera','expand':'arrow-up'}
def circle_app(key):
 # Hand-drawn stepped silhouettes with negative space, not thresholded relief art.
 im=Image.new('RGBA',(24,24)); dr=ImageDraw.Draw(im)
 cyan,purple,light='#70CEFF','#BC93FF','#D7EEFF'
 if key=='circle-chat':
  dr.line([(11,13),(11,9),(13,7),(20,7),(22,9),(22,16),(20,18),(19,18),(19,21),(16,18),(13,18),(11,16)],fill=purple,width=2)
  dr.polygon([(1,5),(3,3),(14,3),(16,5),(16,13),(14,15),(7,15),(3,18),(3,15),(1,13)],fill=cyan)
  dr.polygon([(3,6),(4,5),(13,5),(14,6),(14,12),(13,13),(6,13),(5,14),(5,13),(4,13),(3,12)],fill='#142136')
  for x in (5,8,11): dr.rectangle((x,8,x+1,9),fill=light)
 else:
  dr.polygon([(2,6),(4,4),(8,4),(9,2),(15,2),(16,4),(20,4),(22,6),(22,19),(20,21),(4,21),(2,19)],outline=cyan,width=2)
  dr.polygon([(8,8),(15,8),(18,11),(18,15),(15,18),(8,18),(5,15),(5,11)],outline=purple,width=2)
  dr.rectangle((17,7,19,8),fill=light)
  dr.line([(8,13),(8,11),(10,11)],fill=light,width=1)
 return im
icons={}
for idx,key in enumerate(data['icons']):
 if key in ('circle-chat','moments'):
  path=f'icons/{key}.webp';resources[path]=enc(circle_app(key),lossless=True);icons[key]=path
  continue
 src=root/'public/ui-icons'/f'{key}.png'
 if not src.is_file():src=root/'public/ui-icons'/f'{aliases.get(key,key)}.png'
 if not src.is_file():
  print('stock icon missing',key); continue
 ink=(198,218,246) if key in ('back','chevron-right','chevron-down','close','check') else ((112,206,255) if idx%3!=1 else (188,147,255))
 small=Image.open(src).convert('RGBA').getchannel('A')
 small=small.resize((20,20),Image.Resampling.LANCZOS).point(lambda a:255 if a>=47 else 0)
 im=Image.new('RGBA',(20,20),(*ink,255));im.putalpha(small)
 path=f'icons/{key}.webp';resources[path]=enc(im,lossless=True);icons[key]=path
for motif, glyph in zip(['sprig','wildflower','record','airplane','cottage','cats'],['activity','star','music','send','home','moon']):
 resources[f'art/stamp-{motif}.webp']=resources[icons[glyph]]
# Render a limited UI-title repertoire into block-pixel outlines; extended custom names fall back safely.
title='栖间雨夜电台晏未晞言朔设置夜梦回响班日志聊天室朋友圈第二屏小手机记忆廊模型渠道聊天展示工作流助手号语音听觉相册关于系统主题模型功能晴风奔跑心口微光渴慕撩拨沉溺动窗边暖妒意酸委屈屋檐嗔怒戏谑藏笑雀跃思念平淡日刚好等缕当下心理天气情绪看板内驱力脉冲巡检窗口未完线头起心动念梦境余韵现在前条最新强度小时星期一二三四五六日年月周今天未归档新消息已连接负用户我你思考过程设定工具记忆管理世界书备份诊断说明请求电量总本地使用明细权限供应商订阅功能外观风格与主题信息注入模型选择历史'+''.join(chr(i) for i in range(32,127))
f=ImageFont.truetype(str(args.noto),16,index=2)
mapping={ord(c):'uni%04X'%ord(c) for c in sorted(set(title))}
fb=FontBuilder(1024,isTTF=True);fb.setupGlyphOrder(['.notdef',*mapping.values()]);fb.setupCharacterMap(mapping)
gly={'.notdef':TTGlyphPen(None).glyph()};metrics={'.notdef':(1024,0)}
for code,name in mapping.items():
 c=chr(code);r=Image.new('L',(18,21));ImageDraw.Draw(r).text((1,16),c,font=f,fill=255,anchor='ls')
 pen=TTGlyphPen(None);left=2048
 for y in range(21):
  x=0
  while x<18:
   if r.getpixel((x,y))<85:x+=1;continue
   start=x
   while x<18 and r.getpixel((x,y))>=85:x+=1
   a,b=start*64,(16-y-1)*64;z=x*64;left=min(left,a)
   pen.moveTo((a,b));pen.lineTo((a,b+64));pen.lineTo((z,b+64));pen.lineTo((z,b));pen.closePath()
 gly[name]=pen.glyph();metrics[name]=(int((max(4,round(f.getlength(c)))+1)*64),0 if left==2048 else left)
fb.setupGlyf(gly);fb.setupHorizontalMetrics(metrics);fb.setupHorizontalHeader(ascent=1024,descent=-256)
fb.setupNameTable({'familyName':'Qijian Signal Pixel','styleName':'Regular','uniqueFontIdentifier':'QijianSignalPixel-Regular-01','fullName':'Qijian Signal Pixel Regular','psName':'QijianSignalPixel-Regular','copyright':'Rasterized derivative of Noto Sans CJK, Copyright Adobe and Google. SIL OFL 1.1.'})
fb.setupOS2(sTypoAscender=1024,sTypoDescender=-256,usWinAscent=1088,usWinDescent=320);fb.setupPost();fb.font.flavor='woff';fo=io.BytesIO();fb.font.save(fo);resources['type/signal-pixel.woff']=fo.getvalue()
resources['type/OFL-Noto-CJK.txt']=args.font_license.read_bytes()
if not d:
 pack=base_pack
 pack['icons']=icons
else:
 navy='#101326';metal='#161824';cyan='#52C8FF';violet='#9D5CFF';pink='#ED87F2'
 t=dict(accent=cyan,accentSoft='#23344C',accentContrast='#101326',pageBg=navy,surface=metal,surfaceElevated='#1C2235',card='#161824',field='#1A243A',ink='#EEF3FE',muted='#A9BBD3',line='#465B7E',icon='#BDD5F7',iconMuted='#8C9EB9',iconAccent=cyan,ok='#7CDFC1',warning='#FFAA6E',danger='#FF7992',buttonPrimary=cyan,buttonPrimaryText=navy)
 vals={'home-layout':'radio','home-record-image':home['studio'],'home-flowers-image':home['street'],'home-page-ground':navy,'home-letter-paper':metal,'home-window-border':'#506589','home-ink':'#F0F4FD','home-muted':'#B3BCD4','home-dot-active':pink,'home-window-light':'#FF7A2F','home-quick-art':'url(art/antenna.webp)','home-stamp-paper':metal,'home-stamp-ink':'#C2D8F7','bubble-stitch-layout':'signal','bubble-stitch':'none','bubble-stitch-ai':'#52A2CB','bubble-stitch-me':'#A48AD1','border-style':'solid','border-width':'1px','divider-color':'#405171','settings-rule-style':'none','radius-card':'7px','radius-control':'5px','radius-sheet':'8px','shadow-card':'none','panel-shadow':'none','settings-row-bg':'transparent','settings-group-bg':'transparent','settings-content-bg':'transparent','chat-paper-ground':navy,'chat-topbar-bg':'transparent','chat-topbar-divider':'transparent','chat-composer-bg':'transparent','chat-composer-chrome':'transparent','chat-compose-model-bg':'transparent','circle-game-bg':'transparent','send-bg':'transparent','send-fg':cyan,'relief-image':'none','relief-opacity':'0','relief-native':'0','page-header-height':'0px','dream-cover-art':scene['dream-cover']}
 pages={'home':'settings','moments':'circle','phone-app':'phone','phone-call':'phone','phone-mood':'phone','album':'settings','memory':'settings','dream':'settings','profile':'chat','dialog':'phone'}
 variants=['settings','phone','chat','circle-chat','circle']
 for j,slot in enumerate(data['slots']):
  resolved=pages.get(slot,slot if slot in scene else variants[j%len(variants)])
  vals['paper-'+slot]=scene[resolved]
 for motif in ['sprig','wildflower','record','airplane','cottage','cats']:vals['home-stamp-art-'+motif]=f'url(art/stamp-{motif}.webp)'
 t.update({'--'+k:v for k,v in vals.items()})
 pack=dict(id='qijian-rain-radio',format='qijian-theme-pack',version=1,name='雨夜电台',author='栖间',description='赛博机械雨夜 · 像素信号与电台夜班日志',tokens=t, background=dict(color=navy,opacity=1),font=dict(family='Qijian Signal Pixel',src='type/signal-pixel.woff',scope='headings'),bubble=dict(style='pixel',radius=4,me='rgba(0,0,0,0)',ai='rgba(0,0,0,0)'),icons=icons)
with zipfile.ZipFile(target_pack,'w',compression=zipfile.ZIP_STORED) as z:
 z.writestr(zipfile.ZipInfo('pack.json'),json.dumps(pack,ensure_ascii=False,indent=2))
 for k,v in sorted(resources.items()):z.writestr(zipfile.ZipInfo(k),v)
if d:
 badge=Image.new('RGBA',(32,32),'#11182b');draw=ImageDraw.Draw(badge);draw.rounded_rectangle((1,1,30,30),radius=5,fill='#151c30',outline='#5676a6');badge.alpha_composite(antenna(),(4,4))
 for tier,size in [('mdpi',48),('hdpi',72),('xhdpi',96),('xxhdpi',144),('xxxhdpi',192)]:
  target=root/'android/app/src/main/res'/f'mipmap-{tier}'/'ic_launcher_radio.png'
  target.parent.mkdir(parents=True,exist_ok=True);badge.resize((size,size),Image.Resampling.NEAREST).save(target)
 badge.resize((192,192),Image.Resampling.NEAREST).save(root/'public/brand/favicon-radio.png')
print('icons',len(icons),'page slots',len(data['slots']))
