# 《莫尔曼的救赎》开发交接

这是可独立运行的 Three.js / TypeScript 五章游戏。正式入口是 `src/main.ts` 创建的 `CampaignController`。从仓库根目录使用 Node.js 24、`npm ci`、`npm run dev` 开发。安装依赖需要网络，素材在本地随仓库提供。团队素材的来源与分发范围见 [docs/ASSETS.md](docs/ASSETS.md)。

## 从玩家看到的问题找到代码

| 要改什么 | 从哪里读起 | 如何验证 |
| --- | --- | --- |
| 道路、泉眼、洞口与机关 | [关卡源文件](authoring/levels/) 和 [关卡编辑指南](authoring/README.md)。`src/core/engine.ts` 管颜色与路径，`src/campaign/runtime.ts` 管三维移动和关卡事件 | 改关卡源后执行 `npm run campaign:prepare`，再跑 `src/campaign/golden.test.ts` 的完整解回放 |
| 桥、吊臂、木箱、发芽与特效 | 规则和机关条件见 `src/campaign/runtime.ts`。推箱碰撞在 `forestBox.ts`，表现和时间线绑定在 `src/render/CampaignScene.ts`，泉眼和洞口特效在 `FountainEffects.ts` | 玩到对应格子，检查首次经过、继续移动、撤销及恢复存档时的表现 |
| 序章、关内文字和插图 | `src/content/story.ts` 控制序章。三封信的可见原文绘在 `authoring/images/narrative/` 的 PNG。关内文字的源文件是 `authoring/story.json` | 编辑插图后执行 `python tools/prepare-images.py`。改动信纸原图时，同时更新文字替代说明和对应的图片回归测试，从入口逐页核对 |
| 结局影片、合影、按钮和源码链接 | `src/campaign/CampaignController.ts` 的 `ending()`、`conclusion()`，以及 `src/campaign.css`。照片在 `src/content/team-photo.jpg` | 完成第五章，再通过结算页的「重看结局」复测。检查影片自然结束、逐字显示、停 1 秒、合影淡入、完整显示 5 秒后出现操作 |
| 加载与存档 | `src/campaign/storage.ts` 负责读写和迁移，`runtime.ts` 重建状态。各关模型、贴图和音画按需加载 | 检查空存档、旧存档、刷新继续和章节重开 |

第四章按原片做成沙漠展示关。点击场内 `next`，先出现山谷插图，再点击插图的圆形箭头进入第五章。旧的 `src/app/GameApp.ts` 和 `src/render/GameScene.ts` 属于早期首关样片。

## 提交前

1. 日常改规则或界面，可直接使用已提交的网页资源。修改 `authoring/` 内的关卡、剧情或素材清单后要重新生成，并把相应产物一起提交。
2. 在根目录运行 `npm test -- --maxWorkers=1` 和 `npm run build`。需要对照实际画面时，运行 `npm run preview` 并进入受影响章节。自动回放覆盖规则，动画时序、遮挡和声音仍应在浏览器里检查。
3. 仓库公开可读。向团队贡献修改时，使用 Git 分支和提交。将素材用于新作品或单独分发时，请按素材清单核对相应许可。
