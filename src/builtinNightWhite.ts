import {normalizeThemePack} from './themePack.mjs'

export const NIGHT_WHITE_THEME_ID='qijian-night-white'

let cached:ReturnType<typeof normalizeThemePack>|undefined
export async function loadBuiltInNightWhite(){
  return cached??=normalizeThemePack({
    id:NIGHT_WHITE_THEME_ID,name:'夜白',description:'黑底冷白线条',
    tokens:{
      'home-layout':'night-white',
      'relief-image':'none','relief-native':'0','relief-opacity':'0',
      'bg-page':'#08080b','bg-surface':'#101014','bg-subtle':'#19191e',
      'text-primary':'#f1eff4','text-secondary':'#b4b3bd',
      'border-color':'#555561','divider-color':'#35353f',
      'accent-color':'#f0eef6','accent-text':'#16151b',
      'radius-card':'15px','radius-control':'12px',
      'chat-paper-ground':'#08080b','chat-topbar-bg':'#0c0c10','chat-topbar-divider':'#373740',
      'chat-composer-bg':'#0d0d11','chat-composer-chrome':'#0d0d11',
      'home-page-ground':'#08080b','home-ink':'#f1eff4','home-window-border':'#555561',
    },
    bubble:{style:'outlined',me:'#1c1b22',ai:'#111116'},
    background:{color:'#08080b'},
  })
}
