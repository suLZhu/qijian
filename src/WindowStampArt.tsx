import type {ReactNode} from 'react'
import type {WindowStampMotif} from './windowStamps.mjs'

export const stampDateCorners:Record<WindowStampMotif,string>={
  sprig:'bottom-end',wildflower:'top-start',record:'bottom-start',
  airplane:'top-end',cottage:'bottom-end',cats:'top-end',
}

// Tiny illustrations, not control icons. The palette comes from the enclosing theme.
const artwork:Record<WindowStampMotif,ReactNode>={
  sprig:<>
    <path stroke="var(--stamp-olive-ink)" d="M12 44C23 34 29 21 40 7"/>
    <path fill="var(--stamp-olive)" d="M19 37C10 33 12 28 11 25c6 2 10 6 8 12Zm4-5c4-5 10-6 15-6-4 7-10 8-15 6Zm4-7c-7-2-9-8-7-12 5 2 8 7 7 12Zm4-5c5-4 9-4 14-3-4 5-9 7-14 3Zm3-6c-4-4-4-8-2-12 3 3 4 8 2 12Zm4-3c1-6 4-9 8-10-1 5-4 9-8 10Z"/>
  </>,
  wildflower:<>
    <path stroke="var(--stamp-olive-ink)" d="M24 44c-1-12 4-18 4-31m-2 19c-4-4-7-4-9-9m9 6 8-7"/>
    <path fill="var(--stamp-olive)" d="M24 31c-6 0-11-5-11-9 6 0 10 4 11 9Zm3-3c2-6 6-8 12-8-1 5-7 8-12 8Z"/>
    <path fill="var(--stamp-petal)" stroke="var(--stamp-honey)" strokeWidth=".65" d="M28 12C17 14 15 5 21 5c3 0 4 3 6 4-3-9 5-11 6-6l-1 6c6-7 12-2 8 3l-8 2c8 3 5 11-1 8l-3-6c-3 9-11 5-8 0Z"/>
    <circle fill="var(--stamp-honey)" cx="28" cy="12" r="3.7"/>
    <circle fill="var(--stamp-clay)" cx="27" cy="12" r="1.25"/>
  </>,
  record:<>
    <path fill="var(--stamp-honey)" stroke="var(--stamp-clay)" d="m6 27 13-12 26 8v11L32 44 6 35Z"/>
    <path fill="var(--stamp-petal)" stroke="var(--stamp-clay)" d="m6 27 13-12 26 8-13 12Z"/>
    <path stroke="var(--stamp-clay)" d="M32 35v9M9 31l19 6m-18-3 15 5"/>
    <g transform="rotate(-8 25 24)">
      <ellipse fill="var(--stamp-sepia)" cx="25" cy="24" rx="12" ry="7.2"/>
      <ellipse stroke="var(--stamp-petal)" opacity=".55" cx="25" cy="24" rx="9" ry="5.1"/>
      <ellipse fill="var(--stamp-honey)" cx="25" cy="24" rx="3.7" ry="2.7"/>
      <path stroke="var(--stamp-petal)" d="m39 17-1 7-7 5"/>
    </g>
  </>,
  airplane:<>
    <path stroke="var(--stamp-honey)" strokeDasharray="1.6 2.3" d="M17 23C3 31 13 44 21 39c5-4-6-6-7-1-1 3 3 7 7 8"/>
    <path fill="var(--stamp-petal)" stroke="var(--stamp-clay)" d="M6 14 44 5 30 26l-8-7-5 5-1-7Z"/>
    <path stroke="var(--stamp-honey)" d="M16 17 44 5 22 19l-5 5"/>
  </>,
  cottage:<>
    <path fill="var(--stamp-honey)" d="M28 1C20 7 29 17 37 12 29 22 16 12 23 5Z"/>
    <path fill="var(--stamp-honey)" d="m41 4 1.2 2.6 2.8.3-2.2 2 .6 2.8L41 10l-2.5 1.7.5-2.8-2.1-2 2.7-.3Z"/>
    <path fill="var(--stamp-olive)" opacity=".62" d="M6 40c-3-6 3-12 7-7 1-7 6-6 8 0l16 1c-2-8 3-12 6-7 4-1 6 5 5 11 1 6-29 8-42 4Z"/>
    <path fill="var(--stamp-petal)" stroke="var(--stamp-clay)" d="m13 31 12-11 12 11v11H13Z"/>
    <path fill="var(--stamp-clay)" d="m10 32 12-13 7-1 12 12-5 2-11-10-11 11Z"/>
    <path fill="var(--stamp-honey)" stroke="var(--stamp-clay)" d="M19 32h5v6h-5zm9 3h4v7h-4z"/>
  </>,
  cats:<>
    <ellipse fill="var(--stamp-honey)" opacity=".23" cx="24" cy="40" rx="24" ry="3.5"/>
    {[{x:1,ink:'var(--stamp-honey)'},{x:15,ink:'var(--stamp-clay)'},{x:30,ink:'var(--stamp-honey)'}].map(({x,ink})=>
      <g key={x} transform={'translate('+x+' '+(x===15?-3:0)+')'}>
        <path fill={ink} stroke="var(--stamp-clay)" strokeWidth=".7" d="M3 28c-3-8-.5-15 1-20l5 5 6-4 1 10c2 4 0 7-2 10 3 3 4 7 3 10-2 3-14 3-16 0-1-3 0-7 2-11Z"/>
        <path fill="var(--stamp-petal)" opacity=".72" d="M4 23c1-4 9-5 11 0-2 2-4 3-6 3s-4-1-5-3zm2 10 3-2 3 2 1 7H5Z"/>
        <path stroke="var(--stamp-sepia)" d="M6 19v.6m6-.6v.6m-4 3 1 .7 1-.7" strokeWidth="1.2"/>
      </g>)}
  </>,
}

export function WindowStampArt({motif}:{motif:WindowStampMotif}){
  return <svg className="qj-window-stamp-print" viewBox="0 0 48 46" aria-hidden="true" focusable="false"
    fill="none" strokeLinecap="round" strokeLinejoin="round">{artwork[motif]}</svg>
}
