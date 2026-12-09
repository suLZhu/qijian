// Settings is no longer a page in the home carousel; use the same shortcut as a person.
export async function openSettings() {
  const find = async selector => {
    for (let i=0;i<180;i++) {
      const item=document.querySelector(selector)
      if(item)return item
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    throw Error('未找到设置路径：'+selector)
  }
  const current = await find('.qj-shade-trigger, .qj-bottom [data-destination="home"]')
  if(!document.querySelector('.qj-shade-trigger'))current.click()
  ;(await find('.qj-shade-trigger')).click()
  ;(await find('.qj-shade-actions [aria-label="设置"]')).click()
  return find('.qj-settings-page')
}
