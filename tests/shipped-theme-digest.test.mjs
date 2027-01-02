import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {packFromZip} from '../src/themePack.mjs'
test('官方独立主题完整 CSS 摘要与实际导入内容一致，不因样式维护悄悄降级',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'qijian-theme-check-'))
 try{
  execFileSync(process.execPath,['scripts/build-theme-packs.mjs',dir],{stdio:'ignore'})
  const source=readFileSync(new URL('../src/themePack.mjs',import.meta.url),'utf8')
  for(const file of readdirSync(dir)){
   const pack=await packFromZip(readFileSync(join(dir,file)))
   const digest=createHash('sha256').update(pack.css).digest('hex')
   assert.ok(source.includes("'"+pack.id+"':'"+digest+"'"),pack.id+' 的可信 CSS 摘要过期')
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
})
