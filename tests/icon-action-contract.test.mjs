import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import ts from 'typescript'

const source=(path)=>readdirSync(path,{withFileTypes:true}).flatMap(entry=>
  entry.isDirectory()?source(join(path,entry.name)):entry.name.endsWith('.tsx')?[join(path,entry.name)]:[])
function isGlyph(node){
  if(!node)return false
  if(ts.isJsxSelfClosingElement(node))return /^Icon[A-Z]/.test(node.tagName.getText())
  if(ts.isConditionalExpression(node))return isGlyph(node.whenTrue)&&isGlyph(node.whenFalse)
  return ts.isParenthesizedExpression(node)&&isGlyph(node.expression)
}
// These glyphs stand in for actions, unlike the authored emoji and artwork
// rendered as data in chat, theme previews and the emoji picker.
const literalActionGlyph=/^(?:[+＋×✕✖−⌄▾←→↑↓‹›«»⋯…▶◀⚙🔍✎➕]\uFE0F?|[.·]{3}|✓{1,2})$/u
function isRawGlyph(node){
  if(!node)return false
  if(ts.isJsxText(node)||ts.isStringLiteralLike(node))return literalActionGlyph.test(node.text.trim())
  if(ts.isConditionalExpression(node))return isRawGlyph(node.whenTrue)||isRawGlyph(node.whenFalse)
  return ts.isParenthesizedExpression(node)&&isRawGlyph(node.expression)
}
test('standalone action icons use shared unframed chrome, not local button frames',()=>{
  const misses=[]
  for(const path of source('src')){
    const program=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
    function visit(node){
      if(ts.isJsxElement(node)&&node.openingElement.tagName.getText()==='button'){
        const children=node.children.filter(child=>!ts.isJsxText(child)||child.getText().trim())
        const child=children[0]
        const value=ts.isJsxExpression(child)?child.expression:child
        if(children.length===1&&isRawGlyph(value)){
          misses.push(path+':'+(program.getLineAndCharacterOfPosition(node.getStart()).line+1)+' literal action glyph')
        }
        if(children.length===1&&isGlyph(value)){
          const attrs=node.openingElement.attributes.properties.filter(ts.isJsxAttribute)
          const classes=attrs.find(attr=>attr.name.getText()==='className')?.initializer?.getText()??''
          // Primary send/stop remains a deliberately prominent control.
          if(!/\bqj-(icon|send)\b/.test(classes)&&!attrs.some(attr=>attr.name.getText()==='data-icon-action')){
            misses.push(path+':'+(program.getLineAndCharacterOfPosition(node.getStart()).line+1))
          }
        }
      }
      ts.forEachChild(node,visit)
    }
    visit(program)
  }
  assert.deepEqual(misses,[])
})
