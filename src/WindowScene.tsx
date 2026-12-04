import {useId} from 'react'

/** Decorative paper-cut artwork; neither scene needs an assistant avatar. */
export function WindowScene({reading=false}:{reading?:boolean}){
  const id=useId()
  return <svg className="qj-window-art" viewBox={reading?'48 102 328 218':'0 0 480 320'}
    preserveAspectRatio={reading?'xMidYMax slice':'xMidYMax meet'} aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={id+'-ink'} x1="0" y1="1" x2="1" y2="0">
        <stop className="qj-art-ink"/><stop className="qj-art-rim" offset="100%"/>
      </linearGradient>
      <linearGradient id={id+'-veil'}>
        <stop className="qj-art-rim"/><stop className="qj-art-light" offset="89%" stopOpacity=".88"/>
        <stop className="qj-art-light" offset="100%" stopOpacity=".38"/>
      </linearGradient>
      <radialGradient id={id+'-glow'}>
        <stop className="qj-art-light"/><stop className="qj-art-light" offset="100%" stopOpacity="0"/>
      </radialGradient>
      <path id={id+'-leaf'} d="M0 0Q4-10 16-10Q13 0 0 0Z"/>
    </defs>
    <ellipse cx={reading?319:332} cy={reading?229:249} rx="137" ry="100" fill={`url(#${id}-glow)`} opacity=".65"/>
    {!reading&&<>
      <g className="qj-art-cloud">
        <path d="M204 204q24-15 43-8 23-18 52-7 23-10 65-5-29 4-50 13-33 3-58 11-20-5-52-4ZM295 251q22-9 36-5 12-12 34-9 22-14 51-9 12-9 37-8-27 15-47 17-25 15-62 18-24-1-49-4Z"/>
        <path d="M27 251Q79 211 131 233T215 242Q264 240 293 270Q338 258 370 276T480 258V320H0Z" opacity=".33"/>
      </g>
      <path className="qj-art-muntin" d="M300 -95h4v397h-4zM16 129h444v3H16z"/>
      <path className="qj-art-glint" d="M305 -95v397m-287-169h439"/>
      <path d="M0 -100H280Q245 0 179 108Q114 209 0 276Z" fill={`url(#${id}-veil)`} opacity=".66"/>
      <path className="qj-art-fold" d="M71 -90Q84 112 0 232M135 -90Q132 143 0 254M197 -90Q169 163 0 270M261 -90Q217 115 58 230" />
      <g className="qj-art-branch">
        <path d="M473 53Q408 38 344 24M472 125Q432 93 374 63M472 181Q462 123 410 106M411 72Q407 50 387 26" fill="none" stroke="currentColor" strokeWidth="1.5"/>
        <use href={'#'+id+'-leaf'} transform="translate(375 35) rotate(144) scale(1.1)"/>
        <use href={'#'+id+'-leaf'} transform="translate(390 44) rotate(-118) scale(1.15)"/>
        <use href={'#'+id+'-leaf'} transform="translate(402 68) rotate(146) scale(1.32)"/>
        <use href={'#'+id+'-leaf'} transform="translate(415 78) rotate(-72) scale(1.24)"/>
        <use href={'#'+id+'-leaf'} transform="translate(430 94) rotate(169) scale(1.4)"/>
        <use href={'#'+id+'-leaf'} transform="translate(447 104) rotate(-63) scale(1.3)"/>
        <use href={'#'+id+'-leaf'} transform="translate(448 119) rotate(152) scale(1.18)"/>
        <use href={'#'+id+'-leaf'} transform="translate(455 136) rotate(-80)"/>
        <use href={'#'+id+'-leaf'} transform="translate(464 156) rotate(154) scale(1.2)"/>
      </g>
    </>}
    <g fill={`url(#${id}-ink)`}>
      {/* Long neck and lowered profile, with a restrained, narrow shoulder. */}
      <path d="M75 313Q79 289 99 264Q117 240 141 226L156 208Q171 202 177 190L179 179Q171 168 172 151Q175 131 196 126Q218 122 234 139Q243 150 239 168L241 179L251 188Q253 191 247 192L242 193L244 198L240 201L239 209Q236 214 229 211L214 205Q201 208 199 224L211 247Q219 268 206 294L196 318Z"/>
      <path d="M175 187Q168 183 170 176Q163 171 167 159Q159 156 167 148Q160 141 174 136Q169 130 182 126Q187 117 196 122Q197 114 207 121Q215 116 223 126Q235 123 239 135Q250 139 246 149Q249 158 239 164L235 176L229 163Q222 172 220 166L217 155Q208 167 203 160L195 173Q185 168 185 182L181 192Z"/>
      <path className="qj-art-detail" d="M179 132q16-15 44-4m-51 24q8-16 27-21m27 57 7 2m-40 30q-17-1-34-13m-14 27q23 17 25 36l-13 32"/>
      {reading?<path d="M164 258Q175 266 184 281L221 285L245 271L256 271L263 275L254 281L246 280L231 293Q222 302 206 302L167 301Q153 300 148 290Z"/>
        :<path d="M169 251Q181 255 193 270L242 250L270 230Q277 225 288 228L299 234Q302 238 298 240L287 235L281 236L289 241Q293 245 288 246L279 242L272 245L249 271L198 294Q181 299 165 289Z"/>}
      {reading?<path d="M231 280q8-17 22-24l22 9q8-18 27-21l-9 19-17 19q-8-2-21-8Z"/>
        :<>
          <path d="M284 244l10-11 2 12 9 6 5 11q30 5 36 23 8 23-9 25h-45q-10-1-7-6 2-4 11-4-5-14-4-27-12-3-16-10l-2-5 9-6Z"/>
          <path d="M342 302q18-7 20-26 3-17 13-19 4-1 5 3 0 3-4 4-6 4-7 19-2 19-24 26Z"/>
        </>}
      {reading&&<path transform="translate(-20)" d="M287 308h26v-3h-12l15-50q18-5 39 0l-10-24q-4-13-19-8l-16 9-7-5q-3-1-4 3l8 7-13 67h-7Z" opacity=".82"/>}
      {!reading&&<path d="M379 305h11l14-42 11 3-11 39h11v-47h10v47h4v-41h11v41h9v6h-70ZM222 288h25l-1 12q-1 6-6 7h-11q-6-2-6-7Zm23 1h7q7 1 3 8-3 4-9 3v-3q7 0 7-4 0-2-8-1Z"/>}
      <path d="M0 307h480v13H0z"/>
    </g>
    {!reading&&<path className="qj-art-glint" d="M1 308h478m-245-24q-6-5 0-10 4-4 2-7"/>}
  </svg>
}
