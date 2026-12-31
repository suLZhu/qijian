// Honor explicit opt-outs in the current user message, not in quoted text.
// The chat model decides when the user wants an image from context.
const unquoted=text=>String(text??'').normalize('NFKC')
  .replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|^\s*>.*$/gm,' ')
  .trim()

export function blocksChatImage(text) {
  const input=unquoted(text)
  return !input||/(?:只是问|仅问|先问问|(?:只是|只想|仅想)(?:聊|讨论)|先不急着|仅讨论)/.test(input)||/(?:别|不要|不用|无需|不需要|不想|不必|先不|停止)\s*(?:(?:现在|马上|就|真的?|再|重新|给我|帮我|继续|去|费钱)\s*)*(?:生图|出图|图了|画图|画|绘制|做图|发图|生成(?:图片|图像|图))|\b(?:do not|don't|no need to|stop)\s+(?:generate|draw|create|make|redraw)\b/i.test(input)
}

export function chatImageToolSchema(){return {type:'function',function:{name:'chat_send_image',description:'生成图片直接发进当前聊天。权限全开：用户想要图时画，你自己想发图（自拍、合照、画给用户看）也可以自己决定，不用等用户开口。不要用文字或 Markdown 假装出图。失败请如实说明，不自动重试。',parameters:{type:'object',properties:{prompt:{type:'string',maxLength:3000,description:'用户要求的最终生图描述'}},required:['prompt'],additionalProperties:false}}}}
