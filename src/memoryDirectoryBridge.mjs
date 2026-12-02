import { Capacitor, registerPlugin } from '@capacitor/core'
const plugin=registerPlugin('QijianMemoryDirectory')

export function memoryDirectoryBridge() {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('QijianMemoryDirectory')) return null
  return {
    status:()=>plugin.status(),
    bind:()=>plugin.bind(),
    hasBinary:async(binding,path)=>(await plugin.hasBinary({binding,path})).exists,
    readBinary:async(binding,path)=>(await plugin.readBinary({binding,path})).content ?? null,
    writeBinary:(binding,path,content)=>plugin.writeBinary({binding,path,content}),
    list:async(binding,path)=>(await plugin.list({binding,path})).entries,
    read:async(binding,path)=>(await plugin.read({binding,path})).content ?? null,
    write:(binding,path,content)=>plugin.write({binding,path,content}),
    remove:(binding,path)=>plugin.remove({binding,path}),
  }
}
