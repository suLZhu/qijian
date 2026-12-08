// Money-spending image generation is opt-in per user turn. Do not scan
// history, character prompts or tool arguments for authorizing words.
export function requestsChatImage(text, { recentImage = false } = {}) {
  const input=String(text??'').normalize('NFKC')
    .replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"/g,' ')
    .trim()
  if(!input)return false
  if(/(?:别|不要|不用|无需|不需要|不想|不必|先不|停止)\s*(?:再|重新|给我|帮我|继续|去)?\s*(?:生图|出图|画图|画|绘制|生成(?:图片|图像|图))|\b(?:do not|don't|no need to|stop)\s+(?:generate|draw|create|make|redraw)\b/i.test(input))return false
  const clauses=input.split(/[，,。！？!?；;\n]/)
  return clauses.some(part=>{
    const clause=part.trim().replace(/^(?:(?:那就|可以|能不能|能否|能|可不可以|我们来|你|请|麻烦|帮我|给我|替我|再|重新|直接|现在|试着)\s*)+/,'')
    if(!clause||/怎么(?:做|画|生成|理解)|如何(?:做|画|生成)/.test(clause)||/^(?:怎么|如何|为什么|什么是|什么叫|教我|告诉我|想知道|看看|解释|请问|how\b|what\b|why\b|tell me\b)/i.test(clause))return false
    if(/^(?:生图|出图|重画|重绘)(?:吧|一下|一张|这张|那张|[:：\s]|$)|^(?:画|绘制|绘画)(?:张|个|只|幅|一[张幅只个人对片组套]|一幅|图|画|出|成|一下)|^(?:生成|创作|画|绘制|做|制作|弄)(?:出|个|一[张幅套组]|张|幅|\s){0,3}(?:图片|图像|图[吧呀嘛吗]|图$|插画|壁纸|头像|海报|封面|效果图|预览图|示意图|设计图|表情包)|^(?:画|绘制|重画|重绘)[这那上](?:一)?张/i.test(clause))return true
    if(/^(?:生成|创作|做|制作|弄)(?:出)?(?:一|两)(?:张|幅|套).{0,36}(?:图片|图像|插画|壁纸|头像|海报|封面|照片|画|图)[吧呀嘛吗~～\s]*$/.test(clause))return true
    if(/^(?:(?:could|can|would) you\s+|please\s+)*?(?:(?:re)?draw|generate|create|make|paint|redraw)\s+(?:(?:me|another|one|a|an|the|this|some)\s+){0,4}(?:image|picture|drawing|illustration|portrait|wallpaper|poster|icon)(?:\b|$)/i.test(clause))return true
    if(!recentImage)return false
    return /^(?:来|换|重来|重新生成)(?:一张|这张|那张)(?:[吧呀哦嘛~～\s]|$)|^这张(?:重来|重新生成)|^(?:把)?(?:这张|上[一]?张)(?:图|图片|画)?(?:的.{1,18})?(?:改成|换成|调整为)|^(?:改成|换成).{1,28}(?:风格|配色|背景|构图)$|^(?:another one|one more|try again|redo this image)(?:\b|$)/i.test(clause)
  })
}
