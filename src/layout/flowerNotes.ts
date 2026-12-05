import type { SettingsSection } from './sections'

const sections: Record<SettingsSection, string> = {
  '外观与主题':'camellia', '聊天与消息':'sweetpea', '供应商与订阅':'bamboo',
  '模型功能':'iris', 'AI 用量账本':'mimosa', '世界书与 MCP':'wisteria',
  '记忆管理':'plum', '工作流':'rosemary', '应用锁':'thorn',
  '安卓原生设置':'fern', '数据与连接':'hydrangea', '诊断与维护':'ginkgo', '关于栖间':'cotton',
}

/** Presentation only: canonical navigation keys and user appearance prefs stay unchanged. */
export function defaultFlower(view: string, section: string | null | undefined, followsDefault: boolean, phoneApp: boolean, memoryTab: string, settingTab?: string) {
  if(view==='settings'){
    if(section==='外观与主题'&&settingTab==='助手主题')return 'appleblossom'
    return section ? sections[section as SettingsSection] : 'osmanthus'
  }
  if(view==='theme') return 'gardenia'
  if(view==='home') return 'jasmine'
  if(view==='circle') return 'lily'
  if(!followsDefault)return undefined
  switch(view){
    case 'phone': return phoneApp?undefined:'magnolia'
    case 'chat': return 'orchid'
    case 'phone-call': return 'snowdrop'
    case 'album': return 'daisy'
    case 'memory-space': return memoryTab==='dream'?'nightflower':'forgetmenot'
    case 'profile': return 'clover'
  }
}

const topFlowers=new Set(['osmanthus','sweetpea','iris','rosemary','cotton','gardenia','snowdrop'])
const marginFlowers=new Set(['camellia','wisteria','plum','fern','ginkgo','clover'])
export function flowerPlacement(flower: string|undefined) {
  return flower && (topFlowers.has(flower)?'top':marginFlowers.has(flower)?'middle':'bottom')
}

const secondSheet=new Set(['jasmine','mimosa','thorn','fern','cotton','nightflower','forgetmenot','clover','appleblossom'])
export function flowerSheet(flower: string|undefined) {
  return flower && (secondSheet.has(flower)?'b':'a')
}
