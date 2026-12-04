# 订阅账号与直连 API 的区别

| 渠道 | 栖间的入口 | 模型与额度 |
| --- | --- | --- |
| GPT / OpenAI | 保留现有 Codex 授权流程，Android 默认浏览器，回环或手动回调 | 仍按原账号同步可用模型及服务返回的限额，不把 Codex 授权等同于通用 API Key |
| Grok / xAI | 保留现有设备码流程，Android 默认浏览器，等候用户授权后再接回 | 仅显示该账号实际返回的目录和周期 |
| Claude / Anthropic | 使用外部浏览器打开 Claude Console；从「接入 API」打开已预填的原生 Claude 协议表单 | Claude API 账单独立。保留已有账号记录，不新增第三方 Claude.ai 订阅登录 |
| Gemini / Google | 使用外部浏览器打开 Google AI Studio；从「接入 API」打开已预填的原生 Gemini 协议表单 | Gemini Developer API 额度与 Google AI 消费者订阅不是一回事；不代用其他应用客户端 |

同一账号的额度以服务端返回内容为准，只有每周限额时只显示一条；无数据不画进度条。模型下拉仅保存启用选择。退订不属于账号移除操作。

参考：[Claude Code 第三方接入政策](https://code.claude.com/docs/en/legal-and-compliance)、[Claude Models API](https://platform.claude.com/docs/en/api/models/list)、[Gemini Models API](https://ai.google.dev/api/models)、[ChatGPT 计划在其他 App 中的授权范围](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)、[xAI API 定价](https://docs.x.ai/developers/pricing)。
