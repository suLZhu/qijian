"""Subset the Simplified Chinese Noto Serif CJK Regular face for 花笺 page titles.

Usage: python scripts/subset-flower-heading.py path/to/NotoSerifCJK-Regular.ttc
The input is the public OFL font; other text still uses the system font stack.
"""
from pathlib import Path
from sys import argv
from fontTools.ttLib import TTFont
from fontTools.subset import Options, Subsetter

root = Path(__file__).resolve().parents[1]
collection = TTFont(argv[1], fontNumber=2)
assert collection['name'].getDebugName(1) == 'Noto Serif CJK SC'
fixed = '栖间设置三人圈子聊天室小手机电话记忆回廊夜梦回响私人相册主题中心归档便签窗口设置诊断与维护新建编辑删除帐号订阅账号聚合线路助手的资料五子棋工作流朋友圈消息全局外观帮助待办小游戏自主足迹今天昨天前天'
sections = (root / 'src/layout/sections.ts').read_text()
codepoints = set(range(0x20,0x7f)) | set(map(ord,fixed+'·：，。？！《》「」·'))
codepoints.update(ord(c) for c in sections if '\u4e00' <= c <= '\u9fff')

options = Options()
options.name_IDs = ['*']
options.name_languages = ['*']
subset = Subsetter(options=options)
subset.populate(unicodes=codepoints)
subset.subset(collection)

family = 'Qijian Paper Song'
postscript = 'QijianPaperSong-Regular'
rename = {1:family,2:'Regular',3:postscript,4:family,6:postscript,16:family,17:'Regular',18:family,21:family,22:'Regular'}
for name in collection['name'].names:
    if name.nameID in rename:
        name.string = rename[name.nameID].encode(name.getEncoding())
cff = collection['CFF '].cff
cff.fontNames = [postscript]
for attribute in ('FamilyName','FullName'):
    setattr(cff.topDictIndex[0],attribute,family)
collection.flavor = 'woff'
collection.save(root / 'src/assets/flower-notes/paper-song.woff')
