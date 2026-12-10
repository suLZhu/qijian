// Both transports use the same cursor traversal. Never publish a first page
// as a complete catalog, or accept a tool not listed by the bound service.
export async function listMcpToolCatalog(listPage,{maxPages=16,maxTools=512,signal}={}){
  const seenCursors=new Set(),tools=new Map()
  let cursor
  for(let page=0;page<maxPages;page++){
    signal?.throwIfAborted()
    const result=await listPage(cursor===undefined?{}:{cursor})
    signal?.throwIfAborted()
    if(!Array.isArray(result?.tools))throw Error('MCP 工具列表无效')
    for(const tool of result.tools){
      if(typeof tool?.name!=='string'||!tool.name.trim()||tool.name.length>200||tools.has(tool.name))continue
      if(tools.size>=maxTools)throw Error('MCP 工具清单超过数量上限')
      tools.set(tool.name,tool)
    }
    const next=result.nextCursor
    if(next===undefined||next===null||next==='')return [...tools.values()]
    if(typeof next!=='string'||next.length>4096||seenCursors.has(next))throw Error('MCP 工具清单分页无效')
    seenCursors.add(next)
    cursor=next
  }
  throw Error('MCP 工具清单超过分页上限')
}
