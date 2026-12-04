import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

test('所有应用内原生多行输入都走同一放大编辑器', () => {
  const root = new URL('../src/', import.meta.url)
  const unexpected = []
  const visit = dir => {
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
      const name = entry.name
      if (entry.isDirectory()) { visit(new URL(name+'/', dir)); continue }
      if (!/\.(jsx|tsx)$/.test(name) || name === 'ExpandableTextarea.tsx') continue
      const path = new URL(name, dir)
      const tree = ts.createSourceFile(path.pathname,readFileSync(path,'utf8'),ts.ScriptTarget.Latest, true)
      const check = node => {
        if (ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)) {
          if (node.tagName.getText(tree)==='textarea') unexpected.push(join(dir.pathname,name)+':'+(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line+1))
        }
        ts.forEachChild(node,check)
      }
      check(tree)
    }
  }
  visit(root)
  assert.deepEqual(unexpected,[],'新增多行编辑字段请使用 ExpandableTextarea')
})
