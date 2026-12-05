const modes = new Set(['turn', 'sequence', 'mention'])

export function circleReplyPrefs(value, members) {
  return {
    mode: modes.has(value?.mode) ? value.mode : 'turn',
    lastSpeaker: members.some(member => member.id === value?.lastSpeaker) ? value.lastSpeaker : '',
  }
}

// Keep the user-visible aliases unique, including when both assistants use
// the same display name. The chat history is still keyed by real IDs.
export function circleMentions(members) {
  const names = members.map(member => member.name.trim().replace(/[@＠]/g,'').trim() || '助手')
  return members.map((member, index) => ({
    ...member,
    alias: names.filter(name => name === names[index]).length > 1 ? names[index]+'（'+(index+1)+'）' : names[index],
  }))
}

export function circleReplyTargets(members, text, prefs) {
  const names = circleMentions(members)
  const mentions = [...text.matchAll(/(?:^|[\s\p{P}])[@＠]/gu)]
    .flatMap(token => {
      const rest=text.slice(token.index+token[0].length)
      const match = [...names].sort((a,b) => b.alias.length-a.alias.length).find(({alias}) =>
        rest.startsWith(alias) && (/^[\s\p{P}]/u.test(rest.slice(alias.length)) || rest.length===alias.length))
      return match ? [match.id] : []
    })
  const ordered = [...new Set(mentions)].flatMap(id=>members.filter(member=>member.id===id))
  if (ordered.length || prefs.mode==='mention') return {targets:ordered}
  if (prefs.mode==='sequence') return {targets:members}
  if (!members.length) return {targets:[]}
  const next=members[(members.findIndex(member=>member.id===prefs.lastSpeaker)+1)%members.length]
  return {targets:[next],lastSpeaker:next.id}
}
