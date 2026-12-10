import {
  BoxGeometry, Color, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera,
  Scene, Shape, ShapeGeometry, Vector2, WebGLRenderer,
} from 'three'

type CorridorNeighbors={hasPrevious:boolean;hasNext:boolean}
function arch(w:number,h:number){
  const half=w/2,bottom=-h/2,shoulder=h/2-half
  const outline=new Shape()
  outline.moveTo(-half,bottom);outline.lineTo(half,bottom);outline.lineTo(half,shoulder)
  outline.absarc(0,shoulder,half,0,Math.PI,false);outline.lineTo(-half,bottom)
  return outline
}

export function mountCorridorScene(node:HTMLElement,neighbors:CorridorNeighbors,onReady:(ready:boolean)=>void){
  let renderer:WebGLRenderer
  try{
    const canvas=document.createElement('canvas')
    const context=canvas.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'})
    if(!context)return
    renderer=new WebGLRenderer({canvas,context,alpha:true,antialias:true,powerPreference:'low-power'})
  }
  catch{return}
  renderer.setClearColor(0,0);renderer.setPixelRatio(Math.min(2,window.devicePixelRatio||1))
  const scene=new Scene()
  const camera=new PerspectiveCamera(22,2.6,.1,30)
  camera.position.set(0,-.12,8.8);camera.lookAt(0,-.12,0)
  const border=new MeshBasicMaterial(),bevel=new MeshBasicMaterial(),pane=new MeshBasicMaterial()
  const shadow=new MeshBasicMaterial({transparent:true,opacity:.16,depthWrite:false})
  const light=new MeshBasicMaterial({transparent:true,opacity:.2,depthWrite:false})
  const relief=new MeshBasicMaterial({transparent:true,opacity:.5,depthWrite:false})
  const frameShape=arch(1.84,2.54)
  const inner=arch(1.63,2.32)
  frameShape.holes.push(new Shape(inner.getPoints().reverse()))
  const frame=new ExtrudeGeometry(frameShape,{depth:.16,bevelThickness:.035,bevelSize:.037,bevelSegments:2,steps:1})
  const glass=new ShapeGeometry(arch(1.67,2.36))
  const mullion=new BoxGeometry(.033,2.28,.05)
  const cross=new BoxGeometry(1.65,.033,.05)
  const sill=new BoxGeometry(2.03,.09,.26)
  const rays=new ShapeGeometry(new Shape([new Vector2(-.64,-1.03),new Vector2(-.31,-1.03),new Vector2(.65,.88),new Vector2(.56,1.00),new Vector2(.29,1.07)]))
  const sun=new ShapeGeometry(new Shape().absarc(0,0,.19,0,Math.PI*2,false))
  const floor=new BoxGeometry(9,.016,.1)
  const shadowGeometry=new BoxGeometry(2.09,.04,.32)
  const widths=[-3.04,0,3.04]
  const windows=widths.map((x,index)=>{
    const window=new Group(),far=index!==1
    window.position.set(x,far?.1:0,far?-.68:.18)
    window.rotation.y=far?(index===0?.25:-.25):0
    window.scale.setScalar(far?.82:1)
    window.add(new Mesh(frame,[bevel,border]),new Mesh(glass,pane))
    const beam=new Mesh(rays,light);beam.position.z=.008; window.add(beam)
    const glow=new Mesh(sun,relief); glow.position.set(.41,.32,.009);window.add(glow)
    const upright=new Mesh(mullion,border),across=new Mesh(cross,border)
    upright.position.z=.08;across.position.set(0,-.12,.08)
    const shelf=new Mesh(sill,bevel);shelf.position.set(0,-1.31,.15)
    const underneath=new Mesh(shadowGeometry,shadow);underneath.position.set(.045,-1.40,.09)
    window.add(upright,across,shelf,underneath)
    scene.add(window)
    return window
  })
  const track=new Mesh(floor,shadow);track.position.set(0,-1.53,-.05);scene.add(track)
  let paused=false
  let paintReady=false
  function reportReady(value:boolean){
    if(value===paintReady)return
    paintReady=value
    onReady(value)
  }
  function draw(){
    if(paused||renderer.getContext().isContextLost()||!camera.aspect||!node.clientWidth||!node.clientHeight){
      reportReady(false)
      return
    }
    try{
      renderer.render(scene,camera)
      reportReady(!renderer.getContext().isContextLost())
    }catch{reportReady(false)}
  }
  function resize(){
    const w=node.clientWidth,h=node.clientHeight
    if(!w||!h)return
    camera.aspect=w/h;camera.updateProjectionMatrix()
    renderer.setSize(w,h,false);draw()
  }

  // Resolve CSS colors using a normal 2D canvas to handle theme pack colors
  // serialized by Chromium as color(srgb ...) as well as legacy hex/RGB.
  const colorSampler=document.createElement('canvas')
  colorSampler.width=colorSampler.height=1
  const sampler=colorSampler.getContext('2d',{willReadFrequently:true})
  const probe=document.createElement('span');probe.hidden=true;node.append(probe)
  function token(name:string){
    probe.style.color='var('+name+')'
    const value=getComputedStyle(probe).color
    if(!sampler)return new Color(value)
    sampler.clearRect(0,0,1,1)
    sampler.fillStyle=value;sampler.fillRect(0,0,1,1)
    const [r,g,b]=sampler.getImageData(0,0,1,1).data
    return new Color('rgb('+r+','+g+','+b+')')
  }
  function applyPalette(){
    const surface=token('--bg-surface'),accent=token('--accent-color'),ink=token('--text-primary')
    border.color.copy(surface).lerp(ink,.37)
    bevel.color.copy(surface).lerp(accent,.14)
    pane.color.copy(surface).lerp(accent,.35)
    relief.color.copy(surface);light.color.copy(surface);shadow.color.copy(ink)
    draw()
  }
  function setNeighbors(value:CorridorNeighbors){
    windows[0].visible=value.hasPrevious
    windows[2].visible=value.hasNext
    draw()
  }
  let animation=0
  function glide(direction:number){
    if(!direction||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    cancelAnimationFrame(animation)
    const start=performance.now(),duration=230
    function frame(now:number){
      const progress=Math.min(1,(now-start)/duration)
      camera.position.x=direction*.65*(1-progress)**3
      camera.lookAt(0,-.12,0);draw()
      animation=progress<1?requestAnimationFrame(frame):0
    }
    animation=requestAnimationFrame(frame)
  }
  const resizeObserver=new ResizeObserver(resize)
  resizeObserver.observe(node)
  const themeObserver=new MutationObserver(applyPalette)
  for(let el:HTMLElement|null=node;el;el=el.parentElement)themeObserver.observe(el,{attributes:true,attributeFilter:['style','class','data-theme','data-theme-pack']})
  const lost=(event:Event)=>{event.preventDefault();paused=true;reportReady(false)}
  const restored=()=>{paused=false;resize();applyPalette()}
  const canvas=renderer.domElement
  canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restored)
  // Apply the palette and size before displaying the WebGL layer.
  windows[0].visible=neighbors.hasPrevious
  windows[2].visible=neighbors.hasNext
  paused=true
  applyPalette()
  node.append(canvas)
  paused=false
  resize()
  return {
    setNeighbors,glide,
    dispose(){
      cancelAnimationFrame(animation)
      resizeObserver.disconnect();themeObserver.disconnect()
      canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restored)
      for(const geometry of [frame,glass,mullion,cross,sill,rays,sun,floor,shadowGeometry])geometry.dispose()
      for(const material of [border,bevel,pane,shadow,light,relief])material.dispose()
      renderer.dispose();renderer.forceContextLoss();canvas.remove();probe.remove()
    },
  }
}
