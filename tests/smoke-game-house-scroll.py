from playwright.sync_api import sync_playwright
import sys,time,os
from pathlib import Path
from tempfile import mkdtemp
port=int(os.getenv('GAME_SCROLL_TEST_PORT','5280'))
origin=f'http://127.0.0.1:{port}'
url=origin+'/tests/browser/game-house-scroll.html'
repo=Path(__file__).resolve().parent.parent
artifacts=Path(os.getenv('GAME_SCROLL_ARTIFACTS') or mkdtemp(prefix='qijian-game-scroll-'))
artifacts.mkdir(parents=True,exist_ok=True)
import subprocess,urllib.request,atexit
server=subprocess.Popen(["node","node_modules/vite/bin/vite.js","--host","127.0.0.1","--port",str(port),"--strictPort"],cwd=repo,stdout=open(artifacts/"vite.log","w"),stderr=subprocess.STDOUT)
atexit.register(server.terminate)
for _ in range(80):
 try:
  urllib.request.urlopen(origin+"/",timeout=1);break
 except:time.sleep(.25)
mode=sys.argv[1] if len(sys.argv)>1 else 'fixed'
sizes=[(360,720)] if mode=='baseline' else [(360,720),(390,844)]
games=[('电子鱼塘','.fish-house','导入私人鱼词包'),('童话旅行','.travel-game','导入私人主题'),('默契五十问','.q50-game','我的问答册'),('零食铺','.snacks-game','导入私人零食名称')]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.getenv('CHROME_BIN') or None,args=['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'],headless=True)
 for w,h in sizes:
  for title,container,last in games:
   page=b.new_page(viewport={'width':w,'height':h},is_mobile=True,has_touch=True,device_scale_factor=1)
   page.on('pageerror',lambda e: print('PAGEERROR',str(e),flush=True))
   page.goto(url,wait_until='domcontentloaded')
   page.get_by_role('button',name='打开甲助手的会话').tap(timeout=30000)
   page.get_by_role('button',name='打开小手机').tap()
   page.get_by_role('button',name='游戏屋',exact=True).tap()
   page.get_by_role('button',name=title,exact=False).first.tap()
   root=page.locator(container).first;root.wait_for()
   page.wait_for_timeout(300)
   cdp=page.context.new_cdp_session(page)
   def chain():
    return root.evaluate("""el=>{let arr=[];for(;el;el=el.parentElement){const cs=getComputedStyle(el);arr.push({c:el.className,y:el.getBoundingClientRect().y,h:el.clientHeight,s:el.scrollHeight,x:el.clientWidth,sx:el.scrollWidth,top:el.scrollTop,overflow:cs.overflowY,touch:cs.touchAction});}return arr}""")
   def swipe(down=False):
    start=h-125 if not down else 145; end=130 if not down else h-125
    cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':w//2,'y':start}]})
    for i in range(1,12):
     cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':w//2,'y':round(start+(end-start)*i/11)}]});page.wait_for_timeout(15)
    cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]});page.wait_for_timeout(180)
   target=root.locator('.q50-saved p').last if title=='默契五十问' else root.get_by_text(last,exact=True).last
   target.wait_for(state='attached')
   def reached():
    return target.evaluate("""el=>{const r=el.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;return r.top>=0&&r.bottom<=innerHeight&&x>=0&&x<=innerWidth&&el.contains(document.elementFromPoint(x,y))}""")
   before=chain()
   for _ in range(5):
    if reached():break
    swipe()
   after=chain()
   ok=reached()
   print(mode,w,h,title,'reached',ok,'scroll',[(x['c'],x['top'],x['h'],x['s'],x['overflow']) for x in after[:6]],flush=True)
   page.screenshot(path=artifacts/f'{mode}-{w}-{games.index((title,container,last))}.png')
   if mode!='baseline':
    assert ok,(title,before,after)
    scroll=page.locator('.game-house-scroll')
    stats=scroll.evaluate('el=>({top:el.scrollTop,height:el.clientHeight,scroll:el.scrollHeight})')
    assert page.locator('.game-house-scroll').count()==1
    if stats['scroll']>stats['height']+2:assert stats['top']>0,(title,stats)
    assert all(x['sx']<=x['x']+2 for x in after[:6]),(title,after)
    if title=='默契五十问':
     # Come back up with physical gestures, tap the start and check the revealed long answer.
     for _ in range(5):swipe(True)
     start=page.get_by_role('button',name='开启问答 / 继续同一组')
     # Opening button sits below options on compact screens: touch-scroll until it is reachable.
     def tap_reached(loc):
      for _ in range(10):
       r=loc.bounding_box();x=r['x']+r['width']/2;y=r['y']+r['height']/2
       ready=loc.evaluate("""el=>{const r=el.getBoundingClientRect();return r.top>=50&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}""")
       if ready:page.touchscreen.tap(x,y);return
       swipe(down=y<100)
      raise AssertionError('button not reachable '+str(loc.bounding_box()))
     tap_reached(start)
     page.locator('.q50-question').wait_for()
     tap_reached(page.get_by_role('button',name='我跳过',exact=True))
     tap_reached(page.get_by_role('button',name='请独立作答',exact=True))
     page.get_by_role('button',name='交换答案 · 揭晓').wait_for(state='attached',timeout=20000)
     page.get_by_role('button',name='交换答案 · 揭晓').wait_for(state='visible')
     # Wait until mock response actually enables exchange.
     page.wait_for_function("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='交换答案 · 揭晓'&&!b.disabled)",timeout=20000)
     tap_reached(page.get_by_role('button',name='交换答案 · 揭晓'))
     answer=page.locator('.q50-exchange article').last;answer.wait_for()
     for _ in range(12):swipe()
     r=answer.bounding_box()
     assert 50<=r['y']+r['height']<=h,(r,chain())
     assert answer.evaluate('el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.bottom-8))}'),(r,chain())
     print(w,h,'long answer bottom reachable',r,flush=True)
     page.screenshot(path=artifacts/f'answer-{w}.png')
    else:
     # Touch the actual visible bottom control, not Playwright's auto-scroll locator click.
     hit=target.bounding_box()
     page.touchscreen.tap(hit['x']+hit['width']/2,hit['y']+hit['height']/2)
     root.locator('input[type=file]').wait_for(state='attached')
   page.close()
 b.close()
