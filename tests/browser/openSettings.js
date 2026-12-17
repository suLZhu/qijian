// Settings and social features are shell shortcuts; Mini Phone is the other root page.
const find = async selector => {
  for (let i=0;i<180;i++) {
    const item=document.querySelector(selector)
    if(item)return item
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  throw Error('未找到快捷路径：'+selector)
}
async function openShortcut(label){
  const current = await find('.qj-shade-trigger, .qj-bottom [data-destination="home"]')
  if(!document.querySelector('.qj-shade-trigger'))current.click()
  ;(await find('.qj-shade-trigger')).click()
  ;(await find('.qj-shade-actions [aria-label="'+label+'"]')).click()
}
export async function openGroup() {
  await openShortcut('群聊')
  return find('.qj-circle-chat')
}
export async function openSettings() {
  await openShortcut('设置')
  return find('.qj-settings-page')
}
export async function openPhone() {
  if(!document.querySelector('.phone-launcher-home')){
    const chatShortcut=document.querySelector('.qj-chat-phone')
    if(chatShortcut)chatShortcut.click()
    else{await returnToHome();(await find('.qj-bottom [data-destination=phone]')).click()}
    await find('.phone-launcher')
  }
  // 三空间默认公共客厅；桌面类 fixture 进 01 私人房间看应用与 Dock。
  const tab=document.querySelector('[data-space-tab="space_1"]')
  if(tab&&tab.getAttribute('aria-pressed')!=='true')tab.click()
  return find('.phone-launcher-home')
}

export async function returnToHome() {
  for(let i=0;i<14;i++){
    if(document.querySelector('.qj-preview-home .qj-home'))return
    const action=document.querySelector('.qj-topbar button[aria-label="返回"], .qj-bottom [data-destination="home"]')
    if(action)action.click()
    await new Promise(resolve=>setTimeout(resolve,75))
  }
  throw Error('未能通过返回导航到主页')
}
