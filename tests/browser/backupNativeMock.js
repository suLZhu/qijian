// 瘦包口径的原生桥 mock：备份文件 + 图片池（分块协议），
// 数据存 sessionStorage，恢复刷新后仍在。供备份类夹具共用。
export function backupNativeMock(filesKey, poolKey) {
  const files = () => JSON.parse(sessionStorage.getItem(filesKey) || '[]')
  const saveFiles = rows => sessionStorage.setItem(filesKey, JSON.stringify(rows))
  const pool = () => JSON.parse(sessionStorage.getItem(poolKey) || '{}')
  const savePool = rows => sessionStorage.setItem(poolKey, JSON.stringify(rows))
  const sessions = new Map()
  let seq = 0
  const byteSize = base64 => Math.floor(base64.length * 3 / 4)
  return {
    status: () => JSON.stringify({ sdk: 35, notifications: true, lockScreen: true, background: true, battery: true, overlay: true, fullScreen: true }),
    saveBackup: (name, content) => {
      saveFiles([...files().filter(row => row.name !== name), { name, content }])
      return JSON.stringify({ ok: true, name })
    },
    listBackups: () => JSON.stringify({
      ok: true,
      files: files().map(row => ({ name: row.name, modifiedAt: Date.now(), size: row.content.length })),
    }),
    readBackup: name => {
      const row = files().find(item => item.name === name)
      return JSON.stringify(row ? { ok: true, content: row.content } : { ok: false, error: '没有这个备份文件' })
    },
    deleteBackup: name => {
      saveFiles(files().filter(row => row.name !== name))
      return JSON.stringify({ ok: true })
    },
    listPool: () => JSON.stringify({
      ok: true,
      files: Object.entries(pool()).map(([name, data]) => ({ name, size: byteSize(data), modifiedAt: Date.now() })),
    }),
    ensurePoolNomedia: () => JSON.stringify({ ok: true }),
    savePoolBegin: (name, mime, size) => {
      if (pool()[name] !== undefined) return JSON.stringify({ ok: true, name, exists: true })
      const id = 'pool-write-' + (++seq)
      sessions.set(id, { name, chunks: [] })
      return JSON.stringify({ ok: true, id, name })
    },
    savePoolChunk: (id, data) => {
      const session = sessions.get(id)
      if (!session) return JSON.stringify({ ok: false, error: '写入会话不存在' })
      session.chunks.push(data)
      return JSON.stringify({ ok: true })
    },
    savePoolCommit: id => {
      const session = sessions.get(id)
      if (!session) return JSON.stringify({ ok: false, error: '写入会话不存在' })
      sessions.delete(id)
      // 分块各自 base64，拼字节再编码，避免块边界填充污染
      const bytes = []
      for (const chunk of session.chunks) {
        const binary = atob(chunk)
        for (let i = 0; i < binary.length; i++) bytes.push(binary.charCodeAt(i))
      }
      let binary = ''
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192))
      const rows = pool()
      rows[session.name] = btoa(binary)
      savePool(rows)
      return JSON.stringify({ ok: true, name: session.name })
    },
    savePoolAbort: id => { sessions.delete(id); return JSON.stringify({ ok: true, cleanupHandled: true }) },
    readPoolBegin: name => pool()[name] !== undefined
      ? JSON.stringify({ ok: true, id: name, name })
      : JSON.stringify({ ok: false, error: '图片池里没有这个文件' }),
    readPoolChunk: id => JSON.stringify({ ok: true, data: pool()[id] || '', eof: true }),
    readPoolEnd: () => JSON.stringify({ ok: true }),
    deletePool: name => {
      const rows = pool()
      delete rows[name]
      savePool(rows)
      return JSON.stringify({ ok: true })
    },
  }
}
