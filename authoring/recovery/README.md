# 从原 Windows 发行包重导五章场景

如果要改格子、剧情、触发条件或画面里的播放时机，从[关卡编辑说明](../README.md)开始即可。这里的脚本用于重新提取模型、动画曲线、光照和连线特效。五章成品位于 [public/assets/campaign](../../public/assets/campaign/)，日常运行用不到 Python、Unity 编辑器或原发行包。

## 准备

需要原 Windows 发行包（Unity 2018.2.10f1）的完整 `12-3Demo_Data` 目录，包括 `level*`、`sharedassets*.assets`、配套资源流、`resources.assets`、`globalgamemanagers.assets`、`Resources/` 和 `Managed/*.dll`。脚本通过序列化文件名和 Unity path ID 寻址，其他版本即使画面相同，ID 也可能不同。

从网页仓库根目录打开 PowerShell。使用 64 位 Python 3.12 以及项目所需的 Node.js。把下列路径中的 `X:\游戏` 改成本机保存发行包的位置。`work/` 在 Git 忽略范围内，建议每次选新的输出目录。HDR 解码需要 Windows 自带的 D3D11 WARP 和 D3DCompiler 47。

```powershell
npm ci
$tools = '.\authoring\recovery'
$data = 'X:\游戏\12-3Demo_Data'
$stage = '.\work\recovery'
py -3.12 -m venv .\work\recovery-venv
$python = '.\work\recovery-venv\Scripts\python.exe'
& $python -m pip install -r "$tools\requirements.txt"
```

## 导出

脚本按顺序运行。第二关的场景导出会读取上一步生成的蒙皮道具清单，记录每个道具对应的 Transform。命令只向指定的工作目录写入结果。

```powershell
& $python "$tools\export_animation_assets.py" --source $data --out $stage --only character
& $python "$tools\export_animation_assets.py" --source $data --out $stage --only props
& $python "$tools\export_animation_assets.py" --source $data --out $stage --only timelines
& $python "$tools\export_animation_assets.py" --source $data --out $stage --only cues
& $python "$tools\export_animation_assets.py" --source $data --out $stage --only verify

& $python "$tools\export_scene_assets.py" --source $data --output "$stage\art"
node "$tools\compress_scene_assets.mjs" "$stage\art"
& $python "$tools\export_hdr_environment.py" --source $data --output "$stage\art"
node "$tools\validate_hdr_environment.mjs" "$stage\art\level1-environment"
& $python "$tools\export_prompts.py" --source $data --output "$stage\prompts"
& $python "$tools\export_flow_effects.py" --source $data --output "$stage\art\flow-effects"

& $python "$tools\prepare_web_art.py" --stage $stage --output "$stage\web-art"
```

| 想重做的资产 | 来源和产物 |
| --- | --- |
| 五章场景、相机、灯光、场内粒子配置 | 发行包场景 `level10/12/14/16/18` 对应网页第一至五章。`art/levelN.glb` 是未压缩场景，`levelN.meshopt.glb` 是网页使用的几何压缩版。只导一章时可用 `--levels 3`，压缩命令也可在最后加 `3`。 |
| 角色、道具、机关动画 | `animation/merman.glb`、七个 `level2-skin-*.glb`、五份 `levelN.runtime.json` 和 `cues.json`。完整曲线另存 `levelN.timelines.json` 供检查。四个可玩章节共有十个事件，第四章由 `next` 接章末插画。 |
| 连线、泉水特效 | `export_flow_effects.py` 可单独运行；[十二个预制体引用](flow-prefabs.json) 对应六种颜色的 Sparkle 和 Nova，从原发行包提取十九张纹理，输出 `particles.png` 和 `emitters.json`。出现场所、播放时机及粒子渲染在 [FountainEffects.ts](../../src/render/FountainEffects.ts) 与 [CampaignController.ts](../../src/campaign/CampaignController.ts)。 |
| 发光材质、反射和交互提示 | [材质槽记录](emission-slots.json) 保存首章建筑 C# 脚本核对过的发光材质编号、原相对路径及文件哈希。HDR 恢复自 `level10` 的 Cubemap；网页用 `three-*.hdr` 六面。提示模型为 `dialog-energy.glb`、`dialog-pickup.glb`、`dialog-portal.glb`。 |
| 章末插画和盘面标记 | 场景导出同时生成四张 1600×900 的章末插画、七个标记原型的 `markers.glb` 和 `night_gradient.png`。 |

如需重转结尾影片和原发行版音频，请先将有 libx264、AAC 编码器的 FFmpeg 加到 PATH，再运行 `& $python "$tools\export_animation_assets.py" --source $data --out $stage --only media`。影片来自 `sharedassets19.resource`，音频取自 AudioClip。输出位于 `$stage\media`，`manifest.json` 列出资源名、来源和解码异常。转码器版本会影响文件大小和哈希。将导出的 `ending.mp4` 与[片尾网页原片](../media/ending-web-original.mp4) 比对后，按[片尾编码命令](../../docs/ASSETS.md#重新生成片尾影片) 生成网页播放文件。

## 用到网页里

`web-art/` 是单独生成的网页候选目录。它把压缩模型命名为 `levelN.glb`，从完整 presentation 中提取网页用到的字段，并把紧凑时间线整理成运行时读取的 `levelN.timelines.json`。坐标从 Unity 转成右手系时反转 Z，仍使用原 Unity 长度单位。保留节点层级、path ID 和材质索引，脚本动画和角色骨骼靠它们找到对象。

先查看 `art/compression-report.json` 及 `animation/verification.json`，再将 `web-art/` 中要替换的文件与 `public/assets/campaign/` 对应位置比对。按文件复制要采用的修改，运行 `npm run campaign:prepare` 更新素材清单，再运行 `npm test -- --maxWorkers=1` 和 `npm run build`。触发条件及覆盖格在 [authoring/levels](../levels/)，第三关树动画的两次触发要分别走一遍。

重导出的四张 `chapter*.png` 与 [authoring/images/campaign](../images/campaign/) 的原图比对。采用新图后，在仓库根目录运行 `python tools/prepare-images.py` 生成同名 WebP，再更新素材清单。

原发行包保存运行时网格、骨骼和烘好的纹理。分层插画、原始建模工程、音轨分轨及作者的粒子编辑工程仍需原作者的源文件。网页文字、合照、序章信纸、UI、字体和手工调整的操作逻辑有各自的维护入口，见[素材与关卡说明](../README.md)。合照不会从发行包再次生成。

交接核对时，五个已有压缩场景与网页 GLB 的 SHA-256 全部一致。另用原发行包重提取了六色泉水特效，图集和发射器参数均与网页逐字节相同；四个可玩章节的十个动画事件与当前在用事件逐项一致。第三关的未压缩 GLB 重新压缩后通过 glTF 校验，哈希与网页版一致。此次使用已有全量导出件核对了打包过程，未重新导出五个完整场景。
