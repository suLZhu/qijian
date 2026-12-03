import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {initMemoryStore,importMemoryRecords,SQLiteMemoryProvider} from '../src/server/agent/MemoryStore.mjs'

const person='assistant-yanweixi'
test('服务端改记忆按助手校验，保留来源、状态和旧记录，重建检索并失效旧向量',()=>{
  const db=new DatabaseSync(':memory:')
  try{
    initMemoryStore(db)
    const store=SQLiteMemoryProvider(db)
    const {record}=store.propose({person,createdBy:'user',title:'旧题词',content:'旧文本',keywords:'旧关键词',category:'共同经历',
      sourceConversationId:'conversation-one',sourceMessageIds:['msg-1']})
    db.prepare("UPDATE memory_records SET embedding=?,embed_model='old' WHERE id=?").run(Buffer.from([1,2,3]),record.id)
    assert.throws(()=>store.edit(record.id,'assistant-yanshuo',{title:'他人不能改'}),{status:404})
    assert.throws(()=>store.edit(record.id,person,{content:'  '}),{status:400})
    const updated=store.edit(record.id,person,{title:'新题词',content:'新正文',keywords:'新关键词',category:'共同经历',person:'another-owner',lifecycle:'rejected'})
    assert.equal(updated.person,person)
    assert.equal(updated.sourceConversationId,'conversation-one')
    assert.deepEqual(updated.sourceMessageIds,['msg-1'])
    assert.equal(updated.lifecycle,'active')
    assert.equal(updated.hasEmbedding,false)
    assert.equal(updated.history[0].state.summary,'旧文本')
    assert.equal(updated.history[0].reason,'edit')
    assert.equal(db.prepare('SELECT title FROM memory_records_fts WHERE memory_id=?').get(record.id).title,'新题词')
    assert.equal(store.edit(record.id,person,{title:'新题词'}).history.length,1,'相同内容无需写另一份历史')
    initMemoryStore(db) // Repeated startup preserves the migration and data.
    assert.equal(store.get(record.id).history.length,1)
    const second=new DatabaseSync(':memory:')
    try{
      initMemoryStore(second)
      assert.equal(importMemoryRecords(second,person,[updated]).imported,1)
      assert.equal(SQLiteMemoryProvider(second).get(record.id).history[0].state.title,'旧题词')
    }finally{second.close()}
  }finally{db.close()}
})
