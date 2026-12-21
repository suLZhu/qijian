// 显式问旧事词表（批1 昨天专项）：冷却豁免、跨窗 lookup、未完成提示、
// 当前窗细节召回共用同一份，避免「记得」有优待、「昨天」没优待。
// 昨天/前天/上周/那天与记得/上次/以前同级，都是他明确在问过去。
export const EXPLICIT_RECALL_RE = /记得|记不记得|上次|上回|以前|之前|先前|那次|当时|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚|前阵子|前些天/u
export const TIME_RECALL_RE = /昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚/u
export const asksExplicitRecall = text => EXPLICIT_RECALL_RE.test(String(text || '').slice(0, 500))
export const asksTimeRecall = text => TIME_RECALL_RE.test(String(text || '').slice(0, 500))
// 剥掉显式/时间问法词后剩下的实质话题（查「耳机」不查「昨天」二字本身）。
export const stripRecallCues = text => String(text || '')
  .replace(/你还记得|还记得|记不记得|你记得|记得|昨天|昨儿|昨晚|前天|上周|上星期|那天|那晚|上次|上回|以前|之前|先前|那次|当时|前阵子|前些天/gu, ' ')
