// 外发敏感词表（批3/4）：embedding / reranker / 向量索引共用同一份。
// 查询、候选原文、消息原文、记忆原文只要命中就不外发到向量/重排服务。
// 工资/病情/住址/手机/邮箱与凭据类同级；手机号/邮箱另按形态匹配，
// 不带「手机号」字样的裸号码同样拦。
export const SENSITIVE_EXTERNAL_RE = /密码|验证码|身份证|银行卡|秘钥|密钥|api[ _-]?key|token|https?:|工资|薪水|月薪|年薪|年收入|收入多少|病情|病历|诊断结果|住院|用药|住址|家庭地址|详细地址|手机号|手机号码|电话号码|邮箱|电子邮箱|e-?mail|1[3-9]\d{9}|[\w.+-]+@[\w-]+\.[\w.]+/iu
export const containsSensitiveExternal = text => SENSITIVE_EXTERNAL_RE.test(String(text || ''))
export const canExternalizeText = text =>
  typeof text === 'string' && !!text.trim() && !containsSensitiveExternal(text)
