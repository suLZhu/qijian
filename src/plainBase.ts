import { TYPOGRAPHY_TOKENS } from './theme'

/**
 * 211 Base/Skin 解耦：主题皮肤总开关。
 *
 * false（当前）= 纯素胚骨架模式：
 *  - 5 套内置主题（花笺/夜白/噗叽抓娃娃/我的蜡笔本/晴空电台）与
 *    .json/.zip 美化包的运行时注入全部旁路，主题文件、导入逻辑、
 *    已存的主题选择数据一律保留不删；
 *  - 全站变量由 plainBaseStyle() 统一给出（与 skin-plain.css 的
 *    --skin-* 一一对应），壁纸/水印/贴纸/装饰头像框/特殊字体关闭；
 *  - 布局几何只认 base-layout.css，未来主题只能覆盖 skin 层变量。
 *
 * 恢复皮肤接入：把这里改回 true，App.tsx 即恢复 applyPackVars(activePack,
 * themeStyle(themePrefs)) 原路径；新皮肤应按 skin-plain.css 的 --skin-*
 * 插槽重新接入，不要再往页面里写几何覆盖。
 */
export const ENABLE_THEME_SKINS = false

/** 素胚色彩（与 skin-plain.css :root --skin-* 保持一致，改一处同步另一处）。 */
export const PLAIN_SKIN = {
  bgPage: '#F7F7F5',
  bgSurface: '#FFFFFF',
  bgControl: '#FFFFFF',
  bgSubtle: '#EFEFED',
  textPrimary: '#1F1F1F',
  textSecondary: '#595959',
  textMuted: '#8C8C8C',
  accent: '#2C2C2C',
  accentText: '#FFFFFF',
  success: '#2F7D4A',
  danger: '#C24136',
  switchOffBg: '#D9D9D5',
  switchOffBorder: '#BDBDB8',
  switchOnBg: '#2C2C2C',
  switchThumb: '#FFFFFF',
  sliderTrack: '#D4D4CF',
  lineColor: '#C8C8C2',
  lineActive: '#2C2C2C',
  lineDivider: '#E5E5E0',
} as const

const SYSTEM_FONT = 'system-ui,"Noto Sans SC",sans-serif'

/**
 * 素胚模式下注入 documentElement 的完整变量表。
 * 旧主题变量名全部映射到素胚值，确保没有任何元素吃到旧主题色隐身；
 * 字号比例（用户设置）保留，字体强制系统字体。
 */
export function plainBaseStyle(scale = 100): Record<string, string> {
  const s = PLAIN_SKIN
  return {
    // --skin-* 插槽（皮肤层唯一入口，见 skin-plain.css）
    '--skin-bg-page': s.bgPage,
    '--skin-bg-surface': s.bgSurface,
    '--skin-bg-control': s.bgControl,
    '--skin-bg-subtle': s.bgSubtle,
    '--skin-text-primary': s.textPrimary,
    '--skin-text-secondary': s.textSecondary,
    '--skin-text-muted': s.textMuted,
    '--skin-accent': s.accent,
    '--skin-accent-text': s.accentText,
    '--skin-success': s.success,
    '--skin-danger': s.danger,
    '--skin-switch-off-bg': s.switchOffBg,
    '--skin-switch-off-border': s.switchOffBorder,
    '--skin-switch-on-bg': s.switchOnBg,
    '--skin-switch-thumb': s.switchThumb,
    '--skin-slider-track': s.sliderTrack,
    '--skin-line-color': s.lineColor,
    '--skin-line-active': s.lineActive,
    '--skin-line-divider': s.lineDivider,
    '--skin-line-width': '1px',
    '--skin-corner-gap': '10px',
    '--skin-border-image': 'none',
    // 基础色（旧变量名 → 素胚）
    '--page-bg': s.bgPage, '--app-bg': s.bgPage, '--wallpaper': s.bgPage, '--wallpaper-opacity': '1',
    '--surface': s.bgSurface, '--surface-elevated': s.bgSurface, '--card': s.bgSurface,
    '--field': s.bgSubtle,
    '--ink': s.textPrimary, '--text-primary': s.textPrimary,
    '--muted': s.textSecondary, '--text-secondary': s.textSecondary,
    '--accent': s.accent, '--primary': s.accent, '--accent-contrast': s.accentText, '--accent-ink': s.accentText,
    '--accent-soft': s.bgSubtle, '--primary-soft': s.bgSubtle,
    '--line': s.lineColor, '--border-color': s.lineColor,
    '--divider': s.lineDivider, '--divider-color': s.lineDivider, '--border-subtle': s.lineDivider,
    '--bg-page': s.bgPage, '--bg-surface': s.bgSurface, '--bg-subtle': s.bgSubtle,
    '--bg-image-page': 'none', '--relief-image': 'none', '--relief-opacity': '0', '--relief-native': '0',
    '--accent-color': s.accent, '--accent-text': s.accentText,
    '--scrim': 'rgba(31,31,31,.42)',
    // 语义色（高对比，杜绝隐身）
    '--ok': s.success, '--ok-soft': '#E3EFE6',
    '--danger': s.danger, '--danger-soft': '#F7E6E3',
    '--warning': '#8A5A00', '--warning-soft': '#F3EAD8',
    '--running': s.accent, '--running-soft': s.bgSubtle,
    '--qj-mood-ok': s.success, '--qj-mood-danger': s.danger, '--qj-mood-warning': '#8A5A00',
    '--qj-icon-sage': s.success, '--qj-icon-blush': s.danger, '--qj-icon-straw': '#8A5A00',
    // 控件
    '--control-bg': s.bgControl, '--control-bg-hover': s.bgSubtle, '--control-bg-active': s.bgSubtle,
    '--control-border': s.lineColor, '--focus-ring': s.accent,
    '--icon': s.textPrimary, '--icon-muted': s.textSecondary, '--icon-accent': s.accent,
    '--icon-ok': s.success, '--icon-warning': '#8A5A00', '--icon-danger': s.danger,
    '--button-primary-bg': s.accent, '--button-primary-fg': s.accentText,
    '--button-secondary-bg': s.bgControl, '--button-secondary-fg': s.textPrimary, '--button-secondary-border': s.lineColor,
    '--button-danger-bg': s.danger, '--button-danger-fg': s.accentText,
    '--theme-icon-color': s.textPrimary,
    // 气泡（素胚：助手白底断角线、用户浅灰底，装饰皮肤冻结）
    '--user-bubble': s.bgSubtle, '--assistant-bubble': s.bgSurface,
    '--bubble-user': s.bgSubtle, '--bubble-assistant': s.bgSurface,
    '--bubble-me-bg': s.bgSubtle, '--bubble-ai-bg': s.bgSurface,
    '--pack-chat-bg': s.bgPage, '--pack-bg-opacity': '1',
    // 形状/间距（骨架几何，主题严禁覆盖）
    '--radius': '2px', '--radius-sm': '2px', '--radius-md': '2px', '--radius-lg': '4px',
    '--radius-sheet': '4px', '--radius-pill': '999px', '--radius-card': '2px',
    '--radius-control': '2px', '--theme-control-radius': '2px',
    '--border-width': '1px', '--border-style': 'solid',
    '--shadow-card': 'none', '--shadow-none': 'none', '--transparent': 'transparent',
    '--shadow-sm': '0 1px 4px rgba(31,31,31,.08)', '--shadow-md': '0 6px 20px rgba(31,31,31,.12)',
    '--shadow-lift': '0 8px 24px rgba(31,31,31,.14)',
    '--space-1': '4px', '--space-2': '8px', '--space-3': '12px',
    '--space-4': '16px', '--space-5': '20px', '--space-6': '24px',
    '--tab-indicator-width': '2px',
    '--pixel-ink': s.textPrimary, '--pixel-paper': s.bgSurface, '--pixel-shadow': 'rgba(31,31,31,.18)',
    // 组件 token（--qj-*，原美化包可覆盖层，素胚锁死）
    '--qj-pill-height': '36px', '--qj-pill-padding': '0 14px', '--qj-pill-radius': '2px',
    '--qj-pill-bg': s.bgControl, '--qj-pill-fg': s.textPrimary, '--qj-pill-border': s.lineColor,
    '--qj-pill-shadow': 'none', '--qj-pill-mask': 'none', '--qj-pill-clip': 'none',
    '--qj-pill-primary-bg': s.accent, '--qj-pill-primary-fg': s.accentText,
    '--qj-pill-soft-bg': s.bgSubtle, '--qj-pill-soft-fg': s.textPrimary,
    '--qj-panel-radius': '2px', '--qj-panel-bg': s.bgSurface, '--qj-panel-border': s.lineColor,
    '--qj-panel-shadow': 'none',
    '--qj-row-divider-inset': '0px',
    '--qj-action-height': '36px', '--qj-action-padding': '0 14px', '--qj-action-radius': '2px',
    '--qj-action-bg': s.bgControl, '--qj-action-fg': s.textPrimary, '--qj-action-border': s.lineColor,
    '--qj-action-active-fg': s.accent, '--qj-action-shadow': 'none',
    '--qj-action-mask': 'none', '--qj-action-clip': 'none',
    '--qj-range-track-size': '4px', '--qj-range-track-bg': s.sliderTrack, '--qj-range-tick-color': s.lineColor,
    '--qj-range-thumb-size': '18px', '--qj-range-thumb-radius': '50%',
    '--qj-range-thumb-bg': s.accent, '--qj-range-thumb-border': s.accent,
    '--qj-send-bg': s.accent, '--qj-send-fg': s.accentText,
    '--qj-danger-action-fg': s.danger,
    '--qj-check-bg': s.bgControl, '--qj-check-fg': s.textPrimary,
    // 首页/设置/聊天装饰色 → 中性；装饰图全部 none
    '--home-page-ground': s.bgPage, '--home-letter-paper': s.bgSurface, '--home-window-border': s.lineColor,
    '--home-ink': s.textPrimary, '--home-muted': s.textSecondary, '--home-dot-active': s.accent,
    '--home-scene-sky': s.bgPage, '--home-scene-horizon': s.bgSubtle, '--home-scene-shade': s.bgSubtle,
    '--home-silhouette': s.textSecondary, '--home-silhouette-rim': s.lineColor,
    '--home-window-light': s.bgSurface, '--home-stamp-paper': s.bgSurface, '--home-stamp-ink': s.textPrimary,
    '--home-stamp-olive': s.success, '--home-stamp-olive-ink': s.success,
    '--home-stamp-honey': '#8A5A00', '--home-stamp-clay': s.danger,
    '--home-stamp-sepia': s.textSecondary, '--home-stamp-petal': s.textMuted,
    '--home-card-bg': s.bgSurface, '--home-pocket-bg': s.bgSurface, '--home-pocket-shadow': 'none',
    '--home-info-bg': s.bgSurface, '--home-binding-ink': s.textPrimary,
    '--home-window-stitch': 'none', '--home-window-stitch-color': s.lineColor,
    '--bubble-stitch': 'none', '--bubble-stitch-me': s.lineColor, '--bubble-stitch-ai': s.lineColor,
    '--settings-row-bg': s.bgSurface, '--settings-group-bg': s.bgSurface,
    '--settings-content-bg': s.bgPage, '--settings-field-bg': s.bgControl,
    '--settings-rule-style': 'solid', '--settings-rule-color': s.lineDivider,
    '--home-pocket-seam': 'none', '--home-pane-seam': 'none', '--home-info-seam': 'none', '--home-state-seam': 'none',
    '--chat-paper-ground': s.bgPage, '--chat-topbar-bg': s.bgSurface, '--chat-topbar-divider': s.lineDivider,
    '--chat-composer-bg': s.bgSurface, '--chat-composer-chrome': s.bgSurface, '--chat-composer-seam': 'none',
    '--chat-compose-model-bg': s.bgSubtle, '--circle-game-bg': s.bgSurface,
    '--home-record-image': 'none', '--home-flowers-image': 'none', '--home-quick-art': 'none',
    '--home-wordmark-art': 'none', '--dream-cover-art': 'none',
    '--home-corner-head': 'none', '--home-corner-foot': 'none',
    '--home-torn-main': 'none', '--home-torn-secondary': 'none',
    '--settings-banner-art': 'none', '--settings-foot-art': 'none',
    '--select-paper-art': 'none', '--chat-paper-trim': 'none',
    '--gingerbread-garland': 'none', '--gingerbread-door': 'none', '--gingerbread-plaque': 'none',
    '--gingerbread-side-left': 'none', '--gingerbread-side-right': 'none',
    '--page-header-art': 'none', '--page-footer-art': 'none',
    '--relief-image-content': 'none',
    '--home-record-art-blend': 'normal', '--home-flowers-art-blend': 'normal',
    // 字体：系统字体，特殊字体冻结；字号比例保留用户设置
    '--font-family': SYSTEM_FONT, '--theme-font-family': SYSTEM_FONT, '--pack-font-family': SYSTEM_FONT,
    '--dream-journal-title-font': SYSTEM_FONT,
    '--font-scale': String(scale / 100),
    ...TYPOGRAPHY_TOKENS,
  }
}
