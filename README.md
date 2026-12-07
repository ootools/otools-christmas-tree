# 圣诞记忆树 · OTools 插件

一棵高保真 3D 交互圣诞树：数万发光粒子、彩灯、雪花、礼物与拍立得照片画廊。可打开本机相册文件夹，把里面的照片挂到树上。

## 来源与改动

场景核心移植自 [Vita0519/ChristmasTree](https://github.com/Vita0519/ChristmasTree)（原生 Three.js 三态机）；早期版本参考 [moleculemmeng020425/christmas-tree](https://github.com/moleculemmeng020425/christmas-tree)（MIT）。OTools 版改动：

- 照片源改为「打开本机相册文件夹」，通过 OTools 宿主目录选择 / 文件读取 API 加载，照片只在本地使用、不上传；纯浏览器预览退化为 `webkitdirectory`；
- 三态机：聚合圣诞树 / 星云散开 / 捏合抓取最近照片飞到镜头前放大；
- 手势识别改为显式开启（默认关闭），关闭时不加载 MediaPipe、不请求摄像头；wasm 与 `hand_landmarker.task` 模型随插件本地打包，开启后仍可离线使用；
- 不使用联网 HDR，材质、灯光、星空与辉光全部本地生成；
- 圣诞铃音与照片选中音由 Web Audio 本地合成，无音频文件、无网络请求，可在工具栏一键静音；
- 增加 OTools 面板工具栏、状态提示和目录读取进度。

## 功能

- **聚合 / 散开**：金球、银块、宝石、尘埃与照片在树形和星云形态之间过渡。
- **打开相册文件夹**：选择本机目录（最多两层，最多 60 张，单张 ≤12 MB），支持 jpg/jpeg/png/webp/gif/bmp/avif；照片保持原始宽高比挂在树上。
- **手势控制（可选）**：握拳聚合、张开手掌散开、挥手连续旋转（位移直接累加，可转整圈）、捏合抓取最近照片放大、松开捏合还原；需摄像头权限，模型与 wasm 已内置。
- **音效**：首次点击后循环播放本地合成的圣诞铃音；捏合选中照片时响一声清脆铃音；工具栏「音效开/关」可静音。
- **鼠标**：拖拽旋转、滚轮缩放。

## 开发

```bash
npm install
npm run dev        # http://127.0.0.1:6681
npm run build      # tsc --noEmit && vite build → dist/
npm run pack       # 构建 + 生成 dist-pack/otools-christmas-tree-<version>.oplg + 校验
```

纯浏览器预览时，宿主 API 不可用，「打开相册文件夹」退化为 `<input webkitdirectory>`，便于验证文件读取逻辑；在 OTools 中走原生目录选择 + `window.otools` 文件读取。

## 发布

`.github/workflows/release-plugin.yml` 与其他独立插件仓一致：推送 `v<版本>` 标签触发构建、Release，并按 `OTOOLS_PUBLISH_MARKET` 变量决定是否提交插件市场。补发市场用 `workflow_dispatch` 指定 `release_tag`，不要重复打 tag。

## License

MIT，见 [LICENSE](LICENSE)。原项目版权归上游作者所有。
