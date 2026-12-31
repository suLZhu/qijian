// 主题目录单一源（审计中风险：capabilities 文案改真）。
// 内置只有花笺；夜白/噗叽/蜡笔/晴空是可导入包文件，导入后才
// 出现在已安装列表。capabilities、工具描述、builtinThemes 都从
// 这里生成说法，不再各写一份「内置花笺+夜白」的假话。导入兼容
// 不变：旧版已装的这些包照常识别、照常可用。
export const BUILTIN_THEMES = [
  { id: 'flower-notes', name: '花笺' },
]
export const IMPORTABLE_THEME_PACKS = [
  { id: 'qijian-night-white', name: '夜白', hint: '荧光白线', colors: ['#08080b', '#19191e', '#7d7c88', '#f1eff4'], file: '栖间主题-夜白.zip' },
  { id: 'qijian-pig-claw', name: '噗叽抓娃娃', hint: '毛绒娃娃 · 奶油橘', colors: ['#fff6e8', '#ffd6ad', '#c2d2b5', '#bd7052'], file: '栖间主题-噗叽抓娃娃.zip' },
  { id: 'qijian-crayon-childbook', name: '我的蜡笔本', hint: '人物手账', colors: ['#e7edf4', '#f5e8d1', '#224b80', '#a84c3d'], file: '栖间主题-我的蜡笔本.zip' },
  { id: 'qijian-rain-radio', name: '晴空电台', hint: '雨后晴空 · 可爱像素', colors: ['#F5FAFF', '#9BD9F6', '#CFBEFF', '#E997CF'], file: '栖间主题-晴空电台.zip' },
]
export const builtinThemeNames = () => BUILTIN_THEMES.map(pack => pack.name).join('、')
export const importableThemeNames = () => IMPORTABLE_THEME_PACKS.map(pack => pack.name).join('、')
// 给模型看的真话：内置与可导入分开说，导入后才算已安装。
export const themeCatalogNote = () =>
  '内置只有' + builtinThemeNames() + '；' + importableThemeNames() +
  '是可导入的主题包文件，用户导入后才出现在已安装列表里，没导入时不要说能直接切到它们'
