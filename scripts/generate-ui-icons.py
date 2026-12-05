import json,sys
from pathlib import Path
import cairosvg
root=Path(__file__).resolve().parents[1]
source=Path(sys.argv[1])
out=root/'public/ui-icons'
out.mkdir(parents=True,exist_ok=True)
flower=out/'flower-notes'
flower.mkdir(exist_ok=True)
mapping=json.loads((root/'scripts/ui-icon-map.json').read_text())
for name, artwork in mapping.items():
    path=(root/'brand/ui-glyphs'/(artwork.split(':',1)[1]+'.svg') if artwork.startswith('project:')
          else source/'icons'/(artwork+'.svg'))
    svg=path.read_text().replace('currentColor','#262626')
    cairosvg.svg2png(bytestring=svg.encode(),write_to=str(out/(name+'.png')),output_width=96,output_height=96)
# Runtime masks are always PNG. Some Android WebViews can fail to paint SVG strokes
# in a mask while still painting filled details such as the photo's tiny sun.
for path in sorted((root/'brand/ui-glyphs/flower-notes').glob('*.svg')):
    cairosvg.svg2png(bytestring=path.read_bytes(),write_to=str(flower/(path.stem+'.png')),output_width=96,output_height=96)
print('Generated',len(mapping),'shared PNG icons and Flower Notes variations')
