# 可选服务器部署

栖间默认本机模式，不必部署服务器。部署可选同步服务器
（`src/server.mjs`）时，环境变量至少包括：

- `AI_HOME_PASSWORD`：登录密码，至少 16 个字符。
- `AI_HOME_SECRET_KEY`：32 字节 hex 密钥。
- `AI_HOME_DB`：SQLite 路径（默认 `./data/ai-home.sqlite`）。
- `AI_HOME_PORT` / `AI_HOME_BIND`：监听端口与地址（默认
  `4180` / `127.0.0.1`）。

## 反向代理与 `AI_HOME_TRUST_PROXY`

服务器默认**不信任** `X-Forwarded-For` 等转发头：直连暴露时
任何人都能伪造转发头绕过登录限流。

部署在反向代理（Nginx、Caddy 等）后面时，必须显式设置：

```sh
AI_HOME_TRUST_PROXY=1
```

不设的后果：所有请求在服务器看来都来自反代的同一个 IP，
登录限流按反代 IP 全局计数——一个人（或一次爆破尝试）触发
限流，会把所有人一起锁在登录门外。

设置 `AI_HOME_TRUST_PROXY=1` 的前提：服务器端口只对反代
开放（保持 `AI_HOME_BIND=127.0.0.1` 或防火墙只放行反代），
且反代会覆写/清理客户端自带的转发头。直连公网暴露时不要
设置此变量。

## 跨域

Android WebView 或独立部署前端跨域访问时，显式配置
`AI_HOME_ALLOWED_ORIGIN` 为前端的准确 Origin；不配置则不
放行跨域。Cookie 的 SameSite 可用 `AI_HOME_COOKIE_SAMESITE`
（`Strict` / `Lax` / `None`）调整，默认 `Strict`。
