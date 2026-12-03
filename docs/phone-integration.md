# 小手机联动

## 电话

从 `src/phoneCallEvents.ts` 导入 `requestIncomingAssistantCall`，在栖间前台调用：

```ts
requestIncomingAssistantCall({
  assistantId: '已存在的助手 ID',
  conversationId: '可选的会话 ID',
  timeoutMs: 30_000,
})
```

返回 `true` 表示本次模拟来电已被接收，弹窗等用户决定。当前已有通话、页面不可见或助手无效时返回 `false`。用户接听前不启用麦克风。仍使用原语音识别、聊天及合成链路，不会拨打真实电话，也不会在进程关闭后接听。通话记录按助手保存在本机，不包含录音或转写。自主生活模块可调用这个接口，本次不增加自动拨号任务。

## 互动组件

- 内置五子棋：`phone_widget_mount` 使用 `{"operation":"create","title":"五子棋","game":"gomoku","embed":true}`，用户确认后才新建，不用让模型输出网页。黑棋由用户落子；白棋用当前助手模型回传短评与 1–15 行列号。模型报错、超时或给出非法坐标时，棋盘退回本地下棋并标明来源。确认的赛果通过现有记忆接口落盘。
- 原生棋盘与沙盒使用同一宿主事件形状：`app_opened`、`user_action`、`game_finished`，并携带助手、应用、棋局/会话标识与状态。客户端不允许模型执行代码或操作其他组件。
- 自定义沙盒需在安装时声明 `realtime: true`，使用时由用户为该应用开启助手联动。只发送经校验的有界数据。用 `qijian.onAction((action, fields, emit) => ...)` 接收交互，在可信点击内调用 `emit('user_action', state)` 或 `emit('game_finished', state)`；用 `qijian.onCommand(command => ...)` 接收文本更新命令（`{type:'widget_update',key,value}`）。自报赛果不能冒充宿主校验过的系统记忆。
- 小手机应用的「发到对话」将同一应用 ID 放进当前会话；不是截图、副本或新棋局。小手机排序只是展示偏好，旧桌面数据和沙盒状态格式保留。


### 自定义组件的样式、读取与存档

- 组件可用嵌入的 `<style>`、CSS 字段与行内样式设计自身颜色和布局。宿主的小手机框架仍走主题变量；组件的样式不作用于桌面或聊天。HTML 是受限片段，外链、外部资源与联网保持禁用。
- `await qijian.context()` 默认返回当前助手的心情、最多 5 条活跃记忆摘要与最近一条梦境摘要，不返回聊天原文、归档、原始梦境独白、私人相册、密钥或其他助手数据。主动把互动数据发给助手仍需要单独授权。修改组件代码后，旧的外发授权不会转移到新代码。
- 每个助手、每个组件 ID 使用独立的本地 JSON 存档。调用 `await qijian.set(key, data)` 保存，并用 `qijian.get(key)` 恢复；最多 30 个键、每键 64 KiB、每组件 160 KiB。保存失败会返回错误，不清空原存档。
- 编辑时使用 `phone_widget_mount` 的 `operation: "update"`，优先传原 ID，也可以用唯一旧名称 `name`，或桌面可见图标位置 `slot`（从 1 开始，不含 Dock）。HTML/CSS/JS 只传要替换的字段。保留原 ID、位置、存档和已有聊天引用；找不到或匹配多个时不新建。新建需用独立名称并经用户确认。
