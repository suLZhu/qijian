import {normalizeThemePack} from './themePack.mjs'

export const PIG_CLAW_THEME_ID='qijian-pig-claw'

let cached:ReturnType<typeof normalizeThemePack>|undefined
export async function loadBuiltInPigClaw(){
  return cached??=normalizeThemePack({
    id:PIG_CLAW_THEME_ID,
    name:'噗叽抓娃娃',
    description:'奶油色、毛绒娃娃和一台可以玩的小机器',
    tokens:{
      'home-layout':'pig-claw',
      'bg-page':'#fff6e8','bg-surface':'#fffaf1','bg-subtle':'#f8ebd9',
      'text-primary':'#533829','text-secondary':'#76523e',
      'border-color':'#e4c6a9','divider-color':'#ead5bd','accent-color':'#a95736','accent-text':'#fff9f0',
      'radius-card':'18px','radius-control':'12px',
      'chat-paper-ground':'#fff6e8','chat-topbar-bg':'#fff7eb','chat-topbar-divider':'#ecd6bf',
      'chat-composer-bg':'#fff7eb','chat-composer-chrome':'#fff7eb',
      'home-page-ground':'#fff6e8','home-window-border':'#dbad88','home-ink':'#65432d',
    },
    bubble:{style:'soft',me:'#ffd6ad',ai:'#fffaf3'},
  })
}
