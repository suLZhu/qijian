// Only the explicitly authorized, immutable per-turn catalogue supplies schemas.
// AJV validates full JSON Schema (no defaults, coercion or unknown field removal).
// No remote schema fetching; unsupported/broken catalogues fail closed.
import Ajv from 'ajv'
import Ajv2019 from 'ajv/dist/2019.js'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import {MAX_TOOL_SCHEMA_CHARS} from './toolSchema.mjs'

const validators=new Map()
const compiled=new WeakMap()
const MAX_SCHEMA_CHARS=MAX_TOOL_SCHEMA_CHARS
function schemaBudget(schema){
  const work=[[schema,0]]
  let nodes=0
  while(work.length){
    const [value,depth]=work.pop()
    if(++nodes>15000||depth>64)throw Error('工具参数校验失败：Schema 结构过大')
    if(!value||typeof value!=='object')continue
    for(const [key,child] of Object.entries(value)){
      // Reference resolution must never issue network requests or reach another catalogue.
      if(['$ref','$dynamicRef','$recursiveRef'].includes(key)&&typeof child==='string'&&!child.startsWith('#'))
        throw Error('工具参数校验失败：不支持远端 Schema 引用')
      work.push([child,depth+1])
    }
  }
  if(JSON.stringify(schema).length>MAX_SCHEMA_CHARS)throw Error('工具参数校验失败：Schema 过大（超过 '+MAX_SCHEMA_CHARS+' 字符执行上限），本轮无法执行；可切完整挂载或让服务方精简定义')
}
function compile(schema){
  if(!schema||typeof schema!=='object'||Array.isArray(schema))throw Error('工具参数校验失败：缺少完整 Schema')
  if(compiled.has(schema))return compiled.get(schema)
  schemaBudget(schema)
  const version=String(schema.$schema||'')
  const Impl=/2020-12/.test(version)?Ajv2020:/2019-09/.test(version)?Ajv2019:Ajv
  let ajv=validators.get(Impl)
  if(!ajv){ajv=new Impl({strict:false,allErrors:false,ownProperties:true,addUsedSchema:false,validateFormats:true});addFormats(ajv);validators.set(Impl,ajv)}
  const validate=ajv.compile(schema)
  compiled.set(schema,validate)
  return validate
}
export function fullToolArgumentProblem(args,schema){
  if(!args||typeof args!=='object'||Array.isArray(args))return '工具参数必须是 JSON 对象'
  try{
    const validate=compile(schema)
    if(validate(args))return ''
    const failure=validate.errors?.[0]
    return '工具参数校验失败：'+(failure?.instancePath||'/')+' '+(failure?.message||'不符合 Schema')
  }catch(error){return '工具参数校验失败：'+String(error?.message||error).slice(0,300)}
}

// Bind the selected immutable full schema to the real service call. The local
// and server MCP endpoints compare against their current service catalogue;
// a changed contract never sends possibly stale arguments to the service.
export async function toolSchemaRevision(schema){
  if(!schema||typeof schema!=='object'||Array.isArray(schema))throw Error('工具参数校验失败：缺少完整 Schema')
  schemaBudget(schema)
  const ordered=value=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(ordered(schema))))
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('')
}
