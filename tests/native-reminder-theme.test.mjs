import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const java='android/app/src/main/java/com/sulzhu/aihome/'
const res='android/app/src/main/res/'

test('full-screen notification and app-owned native dialogs consume one persisted global palette',()=>{
  const reminder=read(java+'ReminderActivity.java')
  const notifier=read(java+'SystemNotifier.java')
  assert.match(notifier,/new Intent\(c, ReminderActivity\.class\)/)
  assert.match(notifier,/setFullScreenIntent\(fullScreen, true\)/)
  assert.match(reminder,/AppLockPalette\.load\(this\)/)
  assert.match(reminder,/setBackgroundColor\(palette\.scrim\)/)
  for(const owner of [reminder,read(java+'QuickReplyActivity.java'),read(java+'NativeRecoveryDialog.java'),read(java+'SystemBridge.java').split('private Button updateDialogButton')[1].split('private void prepareUpdateBackup')[0]]){
    assert.match(owner,/panelOutline\(/)
    assert.match(owner,/panelAction\(/)
    assert.match(owner,/AppLockPalette\.readable\(palette\.text, palette\.panel\)/)
    assert.doesNotMatch(owner,/Color\.(?:rgb|parseColor|WHITE|BLACK)\b/)
  }
})

test('both native recovery dialogs are themed and no bare AlertDialog remains',()=>{
  // 启动未加载框与渲染恢复框曾是全仓仅剩的裸 AlertDialog 白框；
  // 两框共用 NativeRecoveryDialog（色板+qijian_dialog 尺寸）。
  const dialog=read(java+'NativeRecoveryDialog.java')
  assert.match(dialog,/AppLockPalette\.load\(host\)/)
  assert.match(dialog,/R\.dimen\.qijian_dialog_max_width/)
  assert.match(dialog,/R\.dimen\.qijian_dialog_radius/)
  assert.match(read(java+'WebStartupRecovery.java'),/NativeRecoveryDialog\.show\(host,\s*"栖间页面未加载"/)
  assert.match(read(java+'MainActivity.java'),/NativeRecoveryDialog\.show\(this,\s*"栖间页面需要重开"/)
  for(const name of readdirSync(new URL('../'+java,import.meta.url))){
    if(name.endsWith('.java'))
      assert.doesNotMatch(read(java+name),/AlertDialog\.Builder/,name+' 不得残留裸 AlertDialog.Builder')
  }
})

test('uninitialized native palettes have day/night resources, and old bridge payloads remain accepted',()=>{
  const palette=read(java+'AppLockPalette.java')
  const day=read(res+'values/qijian_native_palette.xml')
  const night=read(res+'values-night/qijian_native_palette.xml')
  const names=xml=>[...xml.matchAll(/<color name="([^"]+)"/g)].map(match=>match[1]).sort()
  assert.deepEqual(names(day),names(night))
  assert.equal(names(day).length,8)
  assert.notEqual(day.match(/name="qijian_native_surface">(.*?)</)[1],night.match(/name="qijian_native_surface">(.*?)</)[1])
  assert.match(palette,/getInt\("panel", colors\[1\]\)/)
  assert.match(palette,/getInt\("scrim", fallback\.scrim\)/)
  assert.match(palette,/CSS_RGBA\.matcher\(\(String\) scrimValue\)\.matches\(\)/)
  assert.match(read('src/nativeAppTheme.ts'),/setNativeAppLockTheme\(previousPalette\)/)
  assert.match(read('src/nativeAppTheme.ts'),/setNativeAppLockTheme\(olderPalette\)/)
})
