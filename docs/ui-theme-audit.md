# 栖间界面密度与主题验收

## 主题覆盖顺序

1. 应用把内置主题与字号放到文档根节点。主页、设置各层以及与主壳同级挂载的确认框和权限引导都继承它。
2. 全局美化包只覆盖自己提供的变量。未声明的颜色、圆角和密度保留内置主题值。带壁纸取色的包仍然以包里显式指定的颜色优先。
3. 助手主题只覆盖该助手的聊天与小手机；没有写到的颜色和尺寸继承全局。组件选择器使用对应作用域下的变量，不回读固定默认白色。

默认保留白底细线。表单、弹窗和列表使用相同的颜色、描边、圆角和间距语义；内容字号放大时，控件可增高或换行，安全区和键盘可视区域优先。系统原生选择器、应用内容自带的着色（如自定义微件、记忆场景和代码高亮）不强行覆盖。

## 美化包可选密度变量

变量可以写在包的 `tokens` 下，键名带或不带 `--`。密度尺寸使用 px；越界时拒绝导入，以免控制区被压没。颜色、描边、圆角仍可按原有方式配置。

| 变量 | 范围 |
| --- | --- |
| `ui-control-height` / `ui-row-height` | 30–60px / 34–76px |
| `ui-section-gap` / `ui-content-gutter` | 0–24px / 4–28px |
| `space-1` / `space-2` / `space-3` | 2–8px / 4–16px / 6–20px |
| `space-4` / `space-5` / `space-6` | 8–24px / 10–28px / 12–36px |

## 公共控件的外观变量

普通辅助操作（如切换助手、回到最新、跟随系统字号）默认是图标/文字，无描边和底色；带输入或选中语义的控件仍保留可识别的状态。不要为了统一回到“所有按钮都画胶囊”的做法。

| 使用场景 | 包中可用的变量 |
| --- | --- |
| 无框动作（含主壳图标） | `action-{height,padding,radius,bg,fg,border,active-fg,shadow,clip,mask}` |
| 有框按钮、设置选择胶囊 | `pill-{height,padding,radius,bg,fg,border,shadow,clip,mask}`，以及主/次色 |
| 对话框、下拉列表、聊天/供应商选模面板和 Token 明细 | `panel-{bg,border,radius,shadow}` |
| 全局/聊天字号滑条 | `range-{track-size,track-bg,tick-color,thumb-size,thumb-radius,thumb-bg,thumb-border}` |
| 设置表单分隔线 | `row-divider-inset` |

例如 `"pill-radius": "3px"` 会映射到实际 CSS 读取的 `--qj-pill-radius`；已安装的短名包无需重新导入。关闭美化包会清除它提供的覆盖；助手的局部覆盖出现时优先，未覆盖项继承全局。Android 系统界面与小手机组件自身的绘制依然是独立范围。

## 图标与形状的安全回退

- 图标顺序是「可见的助手主题素材 → 可见的全局主题素材 → 内置 PNG」。嵌入图片在解码和像素检查完成前不替换当前图标；损坏、全透明或零宽字符不会占住图标位置。内置花笺 PNG 保留原来的轮廓，矢量原稿只用于生成，不下发给 WebView 当遮罩。
- `action-clip / action-mask` 和 `pill-clip / pill-mask` 只改变控件底板。标签、图标、焦点以及触控面积不会因为裁切或素材加载失败而消失。
- 新图标先登记 `scripts/ui-icon-map.json`，再接共享图标组件。`tests/icon-system-guard.mjs` 核对名称、资源和主题别名；浏览器像素矩阵覆盖全部图标在不同尺寸和主题下的实际绘制，并覆盖模拟不支持 CSS 遮罩的回退。Android 真机仍需在安装验收包后复查。

## 验收入口

- `tests/browser/theme-component-coverage.html`：在真实设置页导入撕纸示例，验证按钮形状、无框辅助动作、弹窗和两个字号滑条，取消后恢复。
- `tests/browser/ui-density-theme-audit.html`：实际主页面、一级设置、各设置页标签和全局弹窗。追加 `?theme=theme` 会使用夜间基础、部分覆盖包和增大字号，而不是直接在测试节点上改颜色。
- `tests/browser/shell-compact-theme.html`：主页、会话管理、按助手设置及模拟 Android 安全区。
- `tests/browser/provider-themed-narrow.html`：长供应商/模型名称、多 Key、订阅用量、第三层模型编辑和批量操作。
- `tests/browser/popups-compact-theme.html`：确认弹窗、选择器、聊天快捷面板及键盘抬起后的可见区域。

真机验收时重点复查 Android 系统字号放大、键盘弹起、权限系统弹窗和手机 WebView 的字体回退。
