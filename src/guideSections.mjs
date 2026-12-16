// 使用说明分节（181）：按 ## 标题切章，说明页逐章折叠行点开看文本，
// 不再全文摊开。首个 ## 之前是导语（去掉 # 一级标题行）。
export function splitGuideSections(markdown) {
  const text = String(markdown || '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const intro = []
  const sections = []
  let current = null
  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      current = { title: heading[1], body: [] }
      sections.push(current)
    } else if (current) current.body.push(line)
    else if (!/^#\s+/.test(line)) intro.push(line)
  }
  return {
    intro: intro.join('\n').trim(),
    sections: sections.map(section => ({ title: section.title, body: section.body.join('\n').trim() })),
  }
}
