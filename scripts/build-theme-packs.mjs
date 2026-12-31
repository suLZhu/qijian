// 226 主题分解：蜡笔/噗叽/晴空电台的源码在 theme-packs/<name>/，
// 本脚本把每套打成独立可导入 zip（pack.json + theme.css + 资产）。
// 用法：node scripts/build-theme-packs.mjs [输出目录，默认 theme-packs/dist]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const THEME_PACKS = [
  { dir: 'night', file: '栖间主题-夜白.zip' },
  { dir: 'crayon', file: '栖间主题-我的蜡笔本.zip' },
  { dir: 'pig', file: '栖间主题-噗叽抓娃娃.zip' },
  { dir: 'radio', file: '栖间主题-晴空电台.zip' },
]

const outDir = resolve(process.argv[2] || 'theme-packs/dist')
mkdirSync(outDir, { recursive: true })
for (const pack of THEME_PACKS) {
  const src = resolve('theme-packs', pack.dir)
  const out = join(outDir, pack.file)
  // zip 内容以 pack.json/theme.css 在根目录为准，导入器按此解析相对引用。
  execFileSync('python3', ['-c', `
import zipfile, os, sys
src, out = sys.argv[1], sys.argv[2]
# stored entries: older Android WebView has no deflate-raw
with zipfile.ZipFile(out, 'w', zipfile.ZIP_STORED) as z:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(root, name)
            z.write(full, os.path.relpath(full, src))
`, src, out], { stdio: 'inherit' })
  const files = readdirSync(src, { recursive: true }).length
  console.log(pack.file, statSync(out).size, 'bytes,', files, 'entries')
}
console.log('输出目录：' + outDir)
