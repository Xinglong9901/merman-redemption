# 改一关游戏

在项目根目录运行 `npm ci` 安装依赖。网页可以直接使用已经随仓库提交的游戏文件。修改本目录的关卡或素材清单后，在根目录运行以下命令。

```sh
npm run campaign:prepare
npm test -- src/campaign/golden.test.ts --maxWorkers=1
npm run dev
```

第一条命令生成 `public/assets/campaign/level1.json` 至 `level5.json`，并按实际文件内容更新 `asset-manifest.json`。把编辑过的源文件和重新生成的文件一起提交，其他人拉取后就能直接玩。

| 想修改的内容 | 从哪里开始 |
| --- | --- |
| 格子、连接、出生点、目标颜色 | [levels](levels/) 中对应的关卡文件。节点的 `position` 是原 Unity 世界坐标，`row`、`col` 用于计算可直行的道路。颜色是组合值，红 1、黄 2、蓝 4，橙 3、紫 5、绿 6。 |
| 机关或动画的触发条件 | 同一个关卡文件的 `stages`。例如第三关的 `blue-tree` 和 `green-tree` 各有自己的洞口与着色格。具体游戏判定见 [runtime.ts](../src/campaign/runtime.ts)，对话与播放时机见 [CampaignController.ts](../src/campaign/CampaignController.ts)。 |
| 章标题页或关内对话 | [story.json](story.json) 按关卡编号和页码排列。`title: true` 对应章标题页，`text` 保留换行及原文格式。选关菜单中的章节名称来自 [types.ts](../src/campaign/types.ts) 的 `CHAPTERS`。 |
| 开场独白、三封信、章末插画 | [story.ts](../src/content/story.ts) 定义序章顺序及独白。三封信的原文绘在[序章原图](images/narrative/)上。四张章末插画保存在[漫画原图](images/campaign/)，第四章的山谷插画为 `chapter4-2.png`。 |
| 参考解法 | [golden](golden/) 内四个可玩章节的文件保存参考路线和操作序列。修改道路后，用上面的测试验证角色能按真实操作通关。重排或删除格子、改变机关导致旧存档失效时，同时递增该关卡的 `revision`。 |

第四章保留原版展示场景。它在 [level-4.json](levels/level-4.json) 中只有出生节点，完成方式为 `exhibit`。点击场内的 `next` 会显示章末山谷插画，点击插画箭头后才进入第五章。

## 替换模型、音画或字体

更换漫画、信纸或菜单按钮时，编辑 [images](images/) 下的原尺寸 PNG。在仓库根目录用 Pillow 12.3.0 运行 `python tools/prepare-images.py`，再运行 `npm run campaign:prepare`。WebP 成品随代码提交，运行游戏无需安装 Python。漫画、信纸与选关背景保留原尺寸；三个菜单图标使用无损压缩，翻页箭头以 512×512 的透明画布导出。

编辑体素、角色和录音的入口见[素材交接说明](../docs/ASSETS.md)。需要从原 Windows 发行包重新提取正式场景、动画或粒子效果时，请使用[五章重导工具](recovery/README.md)。

[public/assets/campaign](../public/assets/campaign/) 内的 GLB、HDR、字体、音频和影片就是网页加载的版本。每关的 `levelN.presentation.json` 保存摄像机、灯光与模型绑定，`levelN.timelines.json` 和 `cues.json` 保存动画与播放事件，`media.json` 将音频或影片映射到文件。这些导出件在本仓库中直接维护，`campaign:prepare` 会原地读取它们需要登记的文件。替换带动画的模型时应同时检查时间线引用的节点或变换标识。

替换或新增清单内的资源，要在 [asset-sources.json](asset-sources.json) 中登记相对路径、实际来源与授权状态，再运行生成命令重算大小及 SHA-256。合照随 [src/content/team-photo.jpg](../src/content/team-photo.jpg) 打包，序章和合照属于独立资源，不在这份关卡素材校验清单内。
