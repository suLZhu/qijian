import {Capacitor,registerPlugin} from '@capacitor/core'
import {readSystemCapabilities} from './nativeSystem.mjs'
import {assertNoLeftoverRestoreJournal,ordinaryRestoreWriteError} from './restoreWriteGate.mjs'

const plugin=registerPlugin('QijianPhoneFiles')
const STORAGE_KEY='ai-home.phoneFiles.enabled'
const MAX_BYTES=64*1024
const root='下载/栖间/助手文件'
const name={type:'string',description:'只填文件名，不要路径，例如「待办.md」。支持 txt、md、json、csv',maxLength:73}
const text={type:'string',maxLength:MAX_BYTES}
const tool=(key,description,properties,required)=>({
  type:'function',function:{name:key,description:'只限当前助手在手机「栖间」里的文本文件。'+description,
    parameters:{type:'object',properties,required,additionalProperties:false}},
})
export const phoneFileTools=[
  tool('phone_files_list','列出此助手已有文件名。只有用户明确要查看或处理手机文件时才使用。',{},[]),
  tool('phone_file_read','读取指定文本文件，请先让用户批准把该文件内容交给当前模型。较长文件按 nextOffset 继续。',{name,offset:{type:'integer',minimum:0}},['name']),
  tool('phone_file_create','新建文本文件（需确认）；遇到同名文件会拒绝，不会覆盖。',{name,content:text},['name','content']),
  tool('phone_file_replace','修改已有文件（需确认）。先读取，再提供只出现一次的准确原文和替换内容。新文本可留空；原文必须非空。',{name,oldText:{...text,minLength:1},newText:text},['name','oldText','newText']),
]

const operationByName=new Map([
  ['phone_files_list','list'],['phone_file_read','read'],['phone_file_create','create'],['phone_file_replace','replace'],
])
export const isPhoneFileTool=name=>operationByName.has(name)

export function phoneFilesAvailable(){
  return Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('QijianPhoneFiles')&&Number(readSystemCapabilities()?.sdk)>=29
}
export function readPhoneFilesEnabled(storage=undefined){
  try{return (storage??globalThis.localStorage)?.getItem(STORAGE_KEY)==='1'}catch{return false}
}
export function setPhoneFilesEnabled(enabled,storage=undefined){
  try{
    const store=storage??globalThis.localStorage
    // 残留 journal 期间不落盘拼代：返回现值，界面据此明示保存失败。
    if(ordinaryRestoreWriteError(store))return readPhoneFilesEnabled(store)
    store.setItem(STORAGE_KEY,enabled?'1':'0')
    return readPhoneFilesEnabled(store)
  }catch{return false}
}
const encoder=new TextEncoder()
function validName(name){
  if(typeof name!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]{0,67}\.(txt|md|json|csv)$/iu.test(name)||
      name.includes('..')||encoder.encode(name).length>180||/[\r\n]/.test(name))
    throw Error('手机文件只接受文本文件名，不可包含路径')
  return name
}
function validText(text,nonEmpty=false){
  if(typeof text!=='string'||nonEmpty&&!text||text.includes('\0')||text.length>MAX_BYTES||encoder.encode(text).length>MAX_BYTES)
    throw Error('文本无效或超过 64 KiB')
  return text
}
export async function runPhoneFileTool(toolName,person,args,{signal,confirm, available=phoneFilesAvailable, enabled=readPhoneFilesEnabled, run=input=>plugin.run(input)}){
  const operation=operationByName.get(toolName)
  if(!operation||typeof person!=='string'||!person||person.length>128)throw Error('手机文件操作无效')
  const guard=()=>{
    if(signal?.aborted)throw Error('请求已取消')
    if(!available()||!enabled())throw Error('请在「工具箱 → 权限」中开启助手文件访问')
  }
  guard()
  // 新建/修改是数据类写入：残留 journal 期间拒绝（列出/读取照常）。
  if(operation==='create'||operation==='replace')
    assertNoLeftoverRestoreJournal(globalThis.localStorage,'助手文件写入')
  const request={assistant:person,operation}
  if(operation==='list')return run(request)
  const name=request.name=validName(args?.name)
  if(operation==='read'){
    if(args.offset!==undefined&&(!Number.isSafeInteger(args.offset)||args.offset<0||args.offset>MAX_BYTES))
      throw Error('读取位置无效')
    request.offset=args.offset??0
  }else if(operation==='create')request.content=validText(args.content)
  else{
    request.oldText=validText(args.oldText,true)
    request.newText=validText(args.newText)
  }
  const read=operation==='read', create=operation==='create'
  const title=read?'读取手机文件':create?'新建手机文件':'修改手机文件'
  const message=read?'允许读取「'+name+'」？读到的文字会提供给当前聊天模型。'
    :(create?'在「'+root+'」下新建「'+name+'」？不会覆盖同名文件。':'替换「'+name+'」里一段唯一匹配的原文？')
  if(!await confirm({title,message,confirmLabel:read?'允许读取':create?'新建':'确认修改'}))throw Error('用户取消了手机文件操作')
  guard()
  return run(request)
}
