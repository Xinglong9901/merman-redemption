# 素材在哪里，改完怎样进游戏

从仓库根目录执行 `npm ci`、`npm run dev` 就能玩五关。浏览器所需的模型、像素字体、录音、过场和合照都随仓库提供。下面的源件和转换工具供接手美术工作时使用。

| 想改的内容 | 打开这些文件 |
| --- | --- |
| 正式关卡场景、相机、灯光或动画 | [五关运行素材](../public/assets/campaign/) 中的 `levelN.glb` 是 Meshopt 压缩的场景，`levelN.presentation.json` 记录可见性、灯光和物件绑定，`levelN.timelines.json` 记录动画。碰撞格、机关和对话的入口见[关卡编辑说明](../authoring/README.md)。 |
| 体素模型、调色板、早期城市样片 | [77 个原始 VOX](../authoring/vox/Assets/) 可用 MagicaVoxel 编辑。[模型清单](../public/assets/vox/manifest.json) 含每个模型的原项目路径、SHA-256、稳定 ID 和对应 GLB。 |
| 主角和动作 | [character_v1.vox](../authoring/vox/Assets/NEWcharacter/character_v1.vox) 可改体素外观。[角色动画源件](../authoring/art/character/) 包含原 Unity 项目的待机、走路、慢走三个 `.anim` 及 GUID 元数据。[角色 GLB](../public/assets/campaign/merman.glb) 包含游戏使用的蒙皮和三个同名动作，可在支持 glTF 的编辑器打开。 |
| 序章、章间插画、结算合照 | [序章三封信与图集来源](../authoring/images/narrative/)、[原尺寸章间插图及界面图](../authoring/images/campaign/)、[原比例团队合照](../src/content/team-photo.jpg)。编辑 PNG 后运行 `python tools/prepare-images.py`，再运行 `npm run campaign:prepare`。更换信纸原图时也要更新原图清单、剧情数据尺寸和文字替代说明。 |
| 音乐、音效和结尾影片 | [media.json](../public/assets/campaign/media.json) 用文件名对应 18 段录音和结尾影片的两个清晰度版本。[cues.json](../public/assets/campaign/cues.json) 记录场景触发信息。[片尾网页原片](../authoring/media/ending-web-original.mp4) 用于重做播放文件。 |

## 重新生成片尾影片

从仓库根目录运行以下命令。FFmpeg 需要包含 libx264。第一条生成 720p 版，第二条生成慢网用的 480p 版。两者都保留原帧率，直接复制 AAC 音轨，并将 MP4 索引放在文件开头，以便浏览器边下载边播放。

```sh
ffmpeg -y -threads 1 -i authoring/media/ending-web-original.mp4 -map 0:v:0 -map 0:a:0 -c:v libx264 -preset slow -threads 1 -crf 26 -maxrate 1000k -bufsize 1500k -g 60 -pix_fmt yuv420p -c:a copy -movflags +faststart public/assets/campaign/ending.mp4
ffmpeg -y -threads 1 -i authoring/media/ending-web-original.mp4 -map 0:v:0 -map 0:a:0 -vf "scale=854:480:flags=lanczos,setsar=1" -filter_threads 1 -c:v libx264 -preset slow -threads 1 -crf 23 -maxrate 390k -bufsize 220k -g 60 -pix_fmt yuv420p -c:a copy -movflags +faststart public/assets/campaign/ending-lite.mp4
npm run campaign:prepare
```

两档均为 30 帧/秒、878 帧，AAC 音频负载与原片的 SHA-256 一致。峰值按任意连续一秒内的音视频包合计计算。SSIM 是与归档原片全部帧比对的结果，480p 参照画面经相同的 Lanczos 滤镜缩放。

| 版本 | 体积 | 平均码率 | 一秒峰值 | SSIM |
| --- | ---: | ---: | ---: | ---: |
| 归档原片 1280 × 720 | 6.68 MB | 1.827 Mb/s | 4.292 Mb/s | 1 |
| 网页版 1280 × 720 | 3.45 MB | 0.944 Mb/s | 2.131 Mb/s | 0.9784 |
| 慢网版 854 × 480 | 1.69 MB | 0.463 Mb/s | 0.701 Mb/s | 0.9507 |

## 修改一个 VOX

例如修改角色体素后，从仓库根目录执行以下命令。第一条只生成该模型，保留清单内的其他项目。转换工具沿用原 `Assets/...` 路径计算 ID。保留文件名和相对目录，即可让旧样片继续找到它。

```sh
npm run assets:convert -- authoring/vox/Assets/NEWcharacter/character_v1.vox
npm run assets:validate
```

提交修改后的 VOX、对应的 `public/assets/vox/*.glb` 和更新的清单。批量转换所有体素可以运行 `npm run assets:convert`。校验会比对源件数量和 SHA-256，解码生成的网格，并运行 glTF 校验器。

`assets:convert` 生成独立的静态模型，正式五关读取已组装的 `public/assets/campaign/levelN.glb`。要更换正式场景中的单件模型，先在对应 `presentation.json` 里找到物件路径，再用支持 Meshopt 的 glTF 工具替换场景中的目标网格，保留节点层级、朝向、材质槽和 `extras` 内的 Unity 路径与 ID。角色动作还需保留骨骼和动画剪辑名称。[角色发布版骨架索引](../authoring/art/character/release-rig.json) 记录 17 根骨骼、动画绑定和发布文件哈希。改完正式运行资源按[关卡编辑说明](../authoring/README.md) 更新清单，再进入对应场景验证。

`Level-3-Files-dao`、`Level-4-Files` 等是原作者的工作目录名。正式章节顺序分别对应 Windows 发布包的 `level10`、`level12`、`level14`、`level16`、`level18`。比对老素材时以场景内容和节点为准。

## 重新提取早期城市样片

[neoncity0.unity](../authoring/legacy-neoncity0/neoncity0.unity) 是早期霓虹场景的布局源件。[prefab-links.json](../authoring/legacy-neoncity0/prefab-links.json) 保存了 43 个原 prefab 的 GUID、项目内路径和可用的 VOX 对应关系，由原 prefab 和 `.meta` 核对。样片中两处作者电脑的体素路径已改成项目相对路径。

运行 `npm run layout:extract` 可重建 `src/content/generated/legacy-neoncity0-layout.json`。当前样片有 88 个 prefab 实例，其中 71 个关联 VOX、66 个在原层级中启用。这份 Unity 文件只用于提取样片布局。若加入新的 prefab，请在索引里补上它的 GUID 和项目相对路径。

## 需要向原团队取回的材料

| 需要做的事 | 向团队索取或使用的资料 |
| --- | --- |
| 从发布包重新提取完整场景、骨骼或特效 | 向团队索取原 Windows 发布包，按[五章重导说明](../authoring/recovery/README.md)生成候选文件。导出、压缩与校验脚本随仓库提供。团队另存的恢复档案中，`campaign/art/levelN.glb` 保留对应场景的未压缩基线。 |
| 在 Unity 中继续绑定和编辑主角 | 索取原工程中的 `Assets/NEWcharacter/Merman.prefab`、材质、配套的导入插件和原工程设置。交接包提供原动作曲线和带完整骨骼的发布版 GLB。 |
| 修改插画图层、音乐分轨或重新剪辑影片 | 当前随仓库分发的是 PNG、M4A、MP4 等运行文件。分层画稿、录音工程、视频剪辑工程可向相应创作者索取，再把导出版本写回表中的位置。 |

## 素材来源与共享范围

公开仓库保留原资源的来源标记。[关卡素材清单](../public/assets/campaign/asset-manifest.json) 登记 55 个恢复项，[体素清单](../public/assets/vox/manifest.json) 登记 77 个原模型。哈希用于校验复制和转换结果。下表列出仍待补全的署名与许可记录，单独转载或在其他作品中使用素材时请逐项核对。

| 素材 | 待确认的记录 |
| --- | --- |
| 团队美术、模型、文字、章间插图和结尾影片 | 原作者或团队负责人确认可共享的源件、署名和允许的范围。两份素材清单保留 `original-project-public-use-unverified`、`project-authorship-review-required` 等原有标记。 |
| 音乐和音效 | [媒体清单](../public/assets/campaign/media.json) 的许可字段为 `unknown`。逐项确认录音制作者、素材库或来源。Satie 的曲名只能识别作品，这里使用的具体演奏和录音仍需单独核实。结尾影片内的音轨也要计入。 |
| 像素字体 | [原项目 TTF](../authoring/fonts/Zpix.ttf) 与作者 v1.2.1 中的 `dist/Zpix.ttf` 一致。网页使用同一标签下作者提供的完整 [Web 字体](../public/assets/campaign/interface/Zpix.woff2)，共有 22,044 个字形。更新时采用作者发布的成品并核对项目用途与许可。作者说明禁止自行转换、修改和拆分字体。[原版 TTF](https://github.com/SolidZORO/zpix-pixel-font/blob/v1.2.1/dist/Zpix.ttf) · [原版 WOFF2](https://github.com/SolidZORO/zpix-pixel-font/blob/v1.2.1/docs/zpix.woff2) · [许可说明](https://github.com/SolidZORO/zpix-pixel-font#license-and-pricing) |
| 拾色、连线的粒子贴图 | `flow-effects/particles.png` 的来源为 Pixel Arsenal 的 Sparkle / Nova 效果。可从团队恢复档案的 `campaign/art/flow-effects/provenance.json` 追溯。原购买方应核实可访问源素材的成员及可公开分发的形式。 |
| 结算合照 | 分别记录摄影者的授权，以及合照成员对游戏内展示、公开仓库下载和其他用途的同意范围。照片作为独立文件维护，许可单独登记。 |
