# 莫尔曼的救赎

[直接在浏览器里玩](https://xinglong9901.github.io/merman-redemption/)

基于旧 Windows 正式发布包恢复的 Three.js / TypeScript 静态网页游戏。原 Unity 工程和发布包保持只读。

完整流程：开始／继续 → 五页原版序章（黑幕独白及三张信纸）→ 来访、工厂、自由、渎职、重逢 → 约29秒原版结局 → 旅途完成面板。不含独立教学关卡。

第四章按录像保留为原版沙漠展示场景。点击右下角的 next 后出现山谷插画，再点击插画右下角的圆形箭头进入「重逢」。其余四章可完整游玩。

## 运行

安装 Node.js 24 LTS 和 Git，在终端执行以下命令即可从公开仓库克隆项目并启动游戏。

```powershell
git clone https://github.com/Xinglong9901/merman-redemption.git
cd merman-redemption
npm ci
npm run dev
```

访问终端显示的本机地址；手机可在同一局域网访问 Network 地址。不能双击 index.html。正式部署不依赖本机服务、外部字体/CDN、账号或后端。

```powershell
npm test
npm run build
npm run preview
```

`main` 分支更新并通过测试后，GitHub Actions 会将 `dist/` 发布到上方的试玩地址。自行托管时复制此目录中的全部游戏文件，保留子目录和中文文件名。选择支持 WebGL2 的浏览器打开。

只想玩的朋友可以从 [Releases](https://github.com/Xinglong9901/merman-redemption/releases) 下载 `merman-five-chapters.zip`。完整解压后，在有 `index.html` 的目录运行 `python -m http.server 8000 --bind 127.0.0.1`，打开 `http://127.0.0.1:8000/`。这条路径需要 Python 3，下载完成后可断网游玩，关闭终端即可停止。

## 操作和规则

- 点击连通道路移动，同行／同列远端点击展开连续道路，不能穿空地或误连不同高度。
- 抵达泉眼或洞口后，点击角色头顶的闪电方块取色或灌注。经过洞口可以继续前进。
- 任意泉眼能接任意洞口，洞口累计接收颜色，包含需求色后激活。例如蓝色先灌绿色洞口，之后补入黄色即可激活。
- 相遇后，混色沿双方下游传播；三原色同时出现则整步回滚。每格／边最多两条路线。
- 第一、二章可以水平拖动视角，松手后惯性减速。其余三章采用原机位。滚轮与双指可缩放。
- 右上角齿轮展开后可重玩本章或返回选关。长按齿轮或按 F1 可打开辅助操作，使用撤销、重做、静音和道路导航。键盘用户也可用 Tab 聚焦「辅助操作」后按 Enter。
- 第三章沿行走方向推动木箱，推下平台后木箱会回到起点。
- Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z 重做，Space/E 当前操作，Esc 取消路线，H 帮助。
- 进度只存本浏览器。另一页面更新后，旧页面返回选关读取最新进度，避免旧页覆盖新存档。

## 实现结构

- src/core：纯规则 reducer、固定点混色及旧存档兼容。
- src/campaign：V2 三维道路拓扑、机关状态、五章流程、分关存档、剧情和原音乐。
- src/render：正式发布场景 GLB、骨骼 Idle/Walk、原机关时间轴、水体、逐关灯光、HDR反射、低分辨率泛光、颜色叠加和暗角。
- `authoring/` 收录可编辑的五关数据、剧情、参考解法及体素原稿。[关卡编辑指南](authoring/README.md) 说明每类文件的用途。修改关卡源后运行 `npm run campaign:prepare`，把源文件和产物一起提交。
- public/assets/campaign/asset-manifest.json：资源来源名称、SHA-256及授权状态。
- 旧首关 VOX 工具和样片源文件保留供考证；入口已改为五关 CampaignController。

动画只表现规则事件，不决定机关结果；撤销、重开和读档重新构造机关状态。GLB 按章加载，结局影片到终章才请求。第四章按区域合批；标准画质减少阴影成本，使用相同原模型。粒子复用原图集及参数，以有上限的确定性 billboard 批次恢复，不包含 Unity 全套粒子模拟器。

## 验证和边界

给自己的 AI 接手时，让它先读 [AGENTS.md](AGENTS.md) 和 [关卡编辑指南](authoring/README.md)。替换或分享美术、音频、影片前可查阅[素材来源与使用范围](docs/ASSETS.md)。[历次验收记录](RELEASE-QA.md)按版本保留，现版流程以上文及自动测试为准。四个谜题章节使用完整解回放，第四章单独验证展示与换关。

已按指定视频抽查五章和结局。手机帧率、iOS Safari 触控和长时间系统内存仍需对应设备验收。

原音乐按用户决定保留。原录音和部分第三方粒子（Pixel Arsenal）的公共传播授权仍待确认。故事文字使用本地原版 Zpix 完整字体；作者将个人及教育项目列为免费使用，商业使用另行授权。[Zpix 作者说明](https://github.com/SolidZORO/zpix-pixel-font#license-and-pricing)
