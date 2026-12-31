import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  createLifeWorkflow, setLifeWorkflowPaused, listLifeWorkflows,
  updateLifeWorkflow, deleteLifeWorkflow, dueLifeWorkflows,
  pausedDuplicateWorkflowProblem, workflowPatchProblem,
  lifeStateForRestore, ONCE_WORKFLOW_GRACE_MS, LIFE_STORAGE_PREFIX,
} from '../src/autonomyLife.mjs'
import {loadChatMcpMount, formatChatMcpMount, clearChatMcpCatalogCache} from '../src/chatMcpMount.mjs'
import {createChatToolMountPlan} from '../src/chatToolMountPlan.mjs'
import {normalizeMcpInputSchema, MAX_TOOL_SCHEMA_CHARS} from '../src/toolSchema.mjs'
import {toolSchemaRevision, fullToolArgumentProblem} from '../src/bridgeToolSchema.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'

const store = () => {
  const d = new Map()
  return {getItem: k => d.get(k) ?? null, setItem: (k, v) => d.set(k, v), removeItem: k => d.delete(k)}
}
const T = Date.parse('2026-12-30T10:00:00Z'), M = 60000

test('P1-3 暂停工作流微调克隆矩阵全拦：标点/空格/多一步/换kind/挪字段/换名/拆步/改字', () => {
  const s = store()
  const base = {name: '论坛帖', trigger: {type: 'once'}, nextWakeInMinutes: 5,
    steps: [{kind: 'free', text: '去论坛发一条帖子'}]}
  const w = createLifeWorkflow('a', base, T, s)
  setLifeWorkflowPaused('a', w.id, true, T + M, s)
  const variants = {
    同名同步骤: {...base},
    换名: {...base, name: '别的卡'},
    改标点: {...base, name: 'v1', steps: [{kind: 'free', text: '去论坛发一条帖子。'}]},
    加空格: {...base, name: 'v2', steps: [{kind: 'free', text: '去论坛 发一条 帖子'}]},
    多一步: {...base, name: 'v3', steps: [...base.steps, {kind: 'report', text: '回来汇报'}]},
    换kind: {...base, name: 'v4', steps: [{kind: 'report', text: '去论坛发一条帖子'}]},
    挪到理由: {name: 'v5', trigger: {type: 'once'}, nextWakeInMinutes: 5, nextWakeReason: '去论坛发一条帖子'},
    挪到描述: {name: 'v6', trigger: {type: 'once'}, nextWakeInMinutes: 5, description: '去论坛发一条帖子！'},
    拆步: {...base, name: 'v7', steps: [{kind: 'free', text: '去论坛'}, {kind: 'free', text: '发一条帖子'}]},
    改字: {...base, name: 'v8', steps: [{kind: 'free', text: '去论坛发个帖子'}]},
    全角: {...base, name: 'v9', steps: [{kind: 'free', text: '去论坛发一条帖子～'}]},
  }
  for (const [label, input] of Object.entries(variants)) {
    assert.match(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', s), input),
      /用户暂停.*同步骤/, label)
    assert.equal(createLifeWorkflow('a', input, T + 2 * M, s), null, label + ' 新建拒绝')
  }
  assert.equal(listLifeWorkflows('a', s).length, 1)
  // 真正不同的新卡自由；他本人新建/编辑不限
  assert.ok(createLifeWorkflow('a', {...base, name: '读书', steps: [{kind: 'free', text: '去书房读一章小说'}]}, T + 2 * M, s))
  assert.ok(createLifeWorkflow('a', base, T + 2 * M, s, {byUser: true}), '他本人新建同名同步骤不限')
  // 删后重建：助手删不掉暂停卡，重建仍拦
  assert.equal(deleteLifeWorkflow('a', w.id, s), false)
  assert.equal(createLifeWorkflow('a', variants.改标点, T + 3 * M, s), null)
  // 预排下一次：助手改暂停卡 nextWake/trigger 拒绝
  assert.equal(updateLifeWorkflow('a', w.id, {nextWakeInMinutes: 1}, T + 3 * M, s), null)
  assert.match(workflowPatchProblem(listLifeWorkflows('a', s).find(x => x.id === w.id),
    {nextWakeInMinutes: 1}, {workflows: listLifeWorkflows('a', s)}), /用户暂停.*nextWake/)
  // 把另一张卡改成微调克隆也拦
  const other = listLifeWorkflows('a', s).find(x => x.name === '读书')
  assert.equal(updateLifeWorkflow('a', other.id,
    {steps: [{kind: 'free', text: '去论坛发一条帖子。'}], nextWakeInMinutes: 1}, T + 3 * M, s), null)
})

test('P1-3 通用模板卡靠描述认人：挪字段/改标点拦，不同描述自由；运行中暂停每工具前复查', () => {
  const s = store()
  const g = createLifeWorkflow('a', {name: '通用', trigger: {type: 'once'},
    nextWakeInMinutes: 5, description: '去论坛发帖'}, T, s)
  setLifeWorkflowPaused('a', g.id, true, T + M, s)
  for (const input of [
    {name: 'y1', trigger: {type: 'once'}, nextWakeInMinutes: 5, nextWakeReason: '去论坛发帖'},
    {name: 'y2', trigger: {type: 'once'}, nextWakeInMinutes: 5, description: '去论坛发帖。'},
    {name: 'y3', trigger: {type: 'once'}, nextWakeInMinutes: 5, steps: [{kind: 'free', text: '去论坛发帖'}]},
  ]) assert.equal(createLifeWorkflow('a', input, T + M, s), null, JSON.stringify(input))
  assert.ok(createLifeWorkflow('a', {name: 'y4', trigger: {type: 'once'},
    nextWakeInMinutes: 5, description: '去书房读书'}, T + M, s), '不同描述自由')
  // 闹钟/来电套话不误伤：同目标改标点拦，不同目标自由
  const alarm = (goal, reason) => ({name: goal, description: reason,
    trigger: {type: 'once'}, nextWakeInMinutes: 5, nextWakeReason: reason,
    steps: [{kind: 'wake', text: '到点唤醒：' + reason}, {kind: 'free', text: goal},
      {kind: 'report', text: '回来汇报，并决定需不需要下一次主动唤醒'}]})
  const sA = store()
  const aw = createLifeWorkflow('a', alarm('提醒喝水', '喝水'), T, sA)
  setLifeWorkflowPaused('a', aw.id, true, T + M, sA)
  assert.ok(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', sA), alarm('提醒喝水', '喝水。')))
  assert.equal(pausedDuplicateWorkflowProblem(listLifeWorkflows('a', sA), alarm('提醒吃药', '吃药')), '')
  // 暂停中正在跑的真停：工具循环每工具执行前复查 shouldContinue
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const loop = app.slice(app.indexOf('for(const originalCall of toolCalls)'))
  assert.ok(loop.indexOf('shouldContinue') > -1 &&
    loop.indexOf('shouldContinue') < loop.indexOf('disabledCall(call.function.name)'),
    '每工具前复查暂停')
})

test('P1-4 过期一次性终局：助手复活/克隆/删除/改记录全拦，他本人恢复与删除保留', () => {
  const mkExpired = () => {
    const s = store()
    const w = createLifeWorkflow('a', {name: '旧闹钟', trigger: {type: 'once'},
      nextWakeInMinutes: 1, steps: [{kind: 'free', text: '提醒喝水'}]}, T, s)
    // 宽限内仍 due（短暂推迟补跑口径不破）
    assert.equal(dueLifeWorkflows('a', w.nextWakeAt + 23 * 60 * M, s).length, 1)
    assert.equal(dueLifeWorkflows('a', w.nextWakeAt + ONCE_WORKFLOW_GRACE_MS + M, s).length, 0)
    const card = listLifeWorkflows('a', s)[0]
    assert.equal(card.paused, true)
    assert.equal(card.pausedByExpired, true, '过期带终局标记')
    return [s, w]
  }
  { // 复活 + 改记录
    const [s, w] = mkExpired()
    assert.equal(updateLifeWorkflow('a', w.id, {paused: false, nextWakeInMinutes: 5}, T, s), null)
    assert.match(workflowPatchProblem(listLifeWorkflows('a', s)[0],
      {paused: false, nextWakeInMinutes: 5}, {workflows: listLifeWorkflows('a', s)}),
      /已过期.*不能自己复活/)
    assert.equal(updateLifeWorkflow('a', w.id, {description: '改记录'}, T, s), null)
    assert.equal(listLifeWorkflows('a', s)[0].paused, true)
  }
  { // 克隆（含微调）
    const [s] = mkExpired()
    assert.equal(createLifeWorkflow('a', {name: '新卡', trigger: {type: 'once'},
      nextWakeInMinutes: 5, steps: [{kind: 'free', text: '提醒喝水。'}]}, T, s), null)
    assert.ok(createLifeWorkflow('a', {name: '新卡', trigger: {type: 'once'},
      nextWakeInMinutes: 5, steps: [{kind: 'free', text: '提醒吃药'}]}, T, s), '真正不同自由')
  }
  { // 删除
    const [s, w] = mkExpired()
    assert.equal(deleteLifeWorkflow('a', w.id, s), false)
    assert.equal(listLifeWorkflows('a', s).length, 1)
    assert.equal(deleteLifeWorkflow('a', w.id, s, {byUser: true}), true, '他本人可删')
  }
  { // 他本人明确恢复：标记清、真排程
    const [s, w] = mkExpired()
    const at = T + 48 * 60 * M
    assert.equal(setLifeWorkflowPaused('a', w.id, false, at, s), true)
    const card = listLifeWorkflows('a', s)[0]
    assert.equal(card.paused, false)
    assert.equal(card.pausedByExpired, false)
    assert.ok(card.nextWakeAt > at, '恢复真排下一次')
  }
  { // 存量无标记过期卡按运行记录认人
    const s = store()
    const w = createLifeWorkflow('a', {name: '旧闹钟', trigger: {type: 'once'},
      nextWakeInMinutes: 1, steps: [{kind: 'free', text: '提醒喝水'}]}, T, s)
    const life = JSON.parse(s.getItem(LIFE_STORAGE_PREFIX + 'a'))
    Object.assign(life.workflows[0], {paused: true, pausedByUser: false, nextWakeAt: 0,
      runs: [{at: T, summary: '一次性闹钟已错过原定时间超过 24 小时，已暂停不补跑；手动恢复可重新排程',
        toolCalls: 0, nextWakeAt: 0}]})
    delete life.workflows[0].pausedByExpired
    s.setItem(LIFE_STORAGE_PREFIX + 'a', JSON.stringify(life))
    assert.equal(listLifeWorkflows('a', s)[0].pausedByExpired, true)
    assert.equal(deleteLifeWorkflow('a', w.id, s), false)
  }
  { // 恢复备份的过期卡同带标记
    const s = store()
    createLifeWorkflow('a', {name: '旧闹钟', trigger: {type: 'once'},
      nextWakeInMinutes: 1, steps: [{kind: 'free', text: '提醒喝水'}]}, T, s)
    const restored = lifeStateForRestore(s.getItem(LIFE_STORAGE_PREFIX + 'a'), T + 48 * 60 * M)
    assert.equal(restored.workflows[0].pausedByExpired, true)
  }
})

const schemaShapes = [
  ['no_schema', undefined, {}],
  ['null_schema', null, {}],
  ['no_type', {properties: {v: {type: 'string'}}, required: ['v']}, {v: 'x'}],
  ['no_properties', {type: 'object', required: ['v']}, {v: 'x'}],
  ['ref_root', {$ref: '#/$defs/x', $defs: {x: {type: 'object',
    properties: {v: {type: 'string'}}, required: ['v']}}}, {v: 'x'}],
  ['allof_root', {allOf: [{type: 'object', properties: {v: {type: 'string'}}, required: ['v']}]}, {v: 'x'}],
  ['normal_tool', {type: 'object', properties: {v: {type: 'string'}}, required: ['v']}, {v: 'x'}],
]
function mountFetcher(tools) {
  return async path => path.includes('bindings')
    ? Response.json({connectionIds: ['s']})
    : path === '/api/mcp'
      ? Response.json({connections: [{id: 's', name: 'S'}]})
      : Response.json({tools})
}

test('P1-5 schema 形状矩阵：两种挂载同入目录，lookup→describe→执行全程通，revision 同源', async () => {
  const tools = schemaShapes.map(([name, inputSchema]) => ({name, inputSchema}))
  for (const discoverable of [true, false]) {
    clearChatMcpCatalogCache()
    const mount = await loadChatMcpMount(mountFetcher(tools), 'a', undefined, {discoverable})
    assert.equal(mount.tools.length, tools.length, 'discoverable=' + discoverable)
    assert.equal(mount.stats.limited, 0)
    assert.doesNotMatch(formatChatMcpMount(mount.stats), /容量限制/)
    for (const [name, inputSchema, args] of schemaShapes) {
      const route = mount.routes.get('mcp_s_' + name)
      assert.ok(route, name)
      assert.equal(route.rawSchema.type, 'object', name + ' 归一化为 object')
      // 服务端按同一归一化比 revision，不会查得到执行不了
      assert.equal(await toolSchemaRevision(route.rawSchema),
        await toolSchemaRevision(normalizeMcpInputSchema(inputSchema)), name)
      assert.equal(fullToolArgumentProblem(args, route.rawSchema), '', name + ' 参数校验')
      // lookup → 执行（小定义直给或分页读完）
      const plan = createChatToolMountPlan(mount.tools, {text: '晚安', routes: mount.routes})
      const lk = plan.lookup(name)
      assert.equal(lk.ok, true, name)
      assert.equal(lk.loaded[0].executable, true, name)
      const {name: id, schemaVersion} = lk.loaded[0]
      if (!lk.complete) {
        let offset = 0
        for (;;) {
          const page = plan.describe({name: id, schemaVersion, offset})
          assert.equal(page.ok, true, name + ' describe')
          if (page.complete) break
          offset = page.nextOffset
        }
      }
      plan.beginRound()
      const exec = await plan.resolveExecution({name: id, schemaVersion, arguments: args})
      assert.equal(exec.ok, true, name + ' 执行: ' + (exec.error || ''))
    }
  }
  clearChatMcpCatalogCache()
  // 能力清单与实际挂载对账：非 object 形状的 Notion 工具也报可用
  const mount = await loadChatMcpMount(mountFetcher([
    {name: 'notion-search', inputSchema: {properties: {query: {type: 'string'}}}},
  ]), 'a', undefined, {discoverable: true})
  const routes = new Map([...mount.routes].map(([k, r]) => [k, {...r, provider: 'notion'}]))
  const caps = buildCapabilities({toolNames: mount.tools.map(t => t.function.name),
    submittedNames: [], mcpRoutes: routes, lookupAvailable: true})
  const notion = caps.categories.find(c => c.id === 'notion').tools
  assert.equal(notion.find(t => t.name === 'notion-search').available, true)
  clearChatMcpCatalogCache()
})

test('P1-6 超大 schema：上限内分页读完可执行，超上限 lookup 明示不可达', async () => {
  const hugeTool = chars => {
    const schema = {type: 'object',
      properties: {value: {type: 'string', description: 'x'.repeat(chars)}},
      required: ['value']}
    return {type: 'function', function: {name: 'huge_tool', description: 'huge', parameters: schema}}
  }
  // 约 10.4 万与接近 12.8 万上限：读完可执行
  for (const chars of [104_522, MAX_TOOL_SCHEMA_CHARS - 200]) {
    const tool = hugeTool(chars)
    const plan = createChatToolMountPlan([tool], {text: '晚安'})
    const lk = plan.lookup('huge_tool')
    assert.equal(lk.loaded[0].executable, true, chars + ' 可达')
    const {name, schemaVersion} = lk.loaded[0]
    let offset = 0, pages = 0, chunks = ''
    for (;;) {
      const page = plan.describe({name, schemaVersion, offset})
      assert.equal(page.ok, true, chars + ' 第' + pages + '页: ' + (page.error || ''))
      chunks += page.definitionChunk; pages++
      if (page.complete) break
      offset = page.nextOffset
      assert.ok(pages < 80)
    }
    assert.deepEqual(JSON.parse(chunks).parameters, tool.function.parameters)
    plan.beginRound()
    const exec = await plan.resolveExecution({name, schemaVersion, arguments: {value: 'v'}})
    assert.equal(exec.ok, true, chars + ' 执行: ' + (exec.error || ''))
  }
  // 超上限：lookup 明示、describe/execute 明示拒，不反复试
  const plan = createChatToolMountPlan([hugeTool(130_922)], {text: '晚安'})
  const lk = plan.lookup('huge_tool')
  assert.equal(lk.ok, true)
  assert.equal(lk.loaded[0].executable, false)
  assert.match(lk.loaded[0].unreachableReason, /超过 128000 字符执行上限/)
  assert.match(lk.message, /不可达/)
  const {name, schemaVersion} = lk.loaded[0]
  assert.match(plan.describe({name, schemaVersion, offset: 0}).error, /执行上限/)
  plan.beginRound()
  assert.match((await plan.resolveExecution({name, schemaVersion, arguments: {value: 'v'}})).error,
    /执行上限.*未执行/)
  // lookup 报匹配总数
  const many = Array.from({length: 20}, (_, i) => ({type: 'function', function: {
    name: 'svc_tool_' + i, description: 'svc 工具', parameters: {type: 'object', properties: {}}}}))
  const routes = new Map(many.map(t => [t.function.name,
    {name: t.function.name, connectionName: 'svc', id: 's'}]))
  const plan2 = createChatToolMountPlan(many, {text: '晚安', routes})
  const lk2 = plan2.lookup('svc')
  assert.equal(lk2.matched, 20)
  assert.equal(lk2.loaded.length, 8)
  assert.match(lk2.message, /共匹配 20 个，只列前 8 个/)
  // deny 真拦不破
  const denied = createChatToolMountPlan(many, {text: '晚安', routes,
    deniedNames: new Set(['qijian_tool_lookup'])})
  assert.equal(denied.lookup('svc').ok, false)
})
