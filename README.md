# 圣诞记忆树 · OTools 插件

一棵高保真 3D 交互圣诞树：数万发光粒子、彩灯、雪花、礼物与拍立得照片画廊。可打开本机相册文件夹，把里面的照片挂到树上。

## 来源与改动

移植自 [moleculemmeng020425/christmas-tree](https://github.com/moleculemmeng020425/christmas-tree)（MIT，原项目首次提交 `63ce95c`，2025-11-27），保留其核心场景、shader 与视觉配置。OTools 版改动：

- 照片源从 `public/photos/1.jpg … 31.jpg` 改为「内置示例照片 + 本机文件夹」，通过 OTools 宿主目录选择 / 文件读取 API 加载，照片只在本地使用，不上传；
- 去掉 `Environment preset="night"` 的联网 HDR 依赖，改用本地灯光，离线打开即可看到完整树体；
- 手势识别改为显式开启（默认关闭），关闭时不加载 MediaPipe、不请求摄像头；开启后模型与 wasm 从 CDN 按需获取，需要联网；
- 增加 OTools 面板工具栏、状态提示和目录读取进度。

## 功能

- **聚合 / 散开**：粒子、照片、彩灯与礼物在树形和星云形态之间过渡。
- **打开相册文件夹**：选择本机目录（最多两层，最多 60 张，单张 ≤12 MB），支持 jpg/jpeg/png/webp/gif/bmp/avif；照片以拍立得形式挂在树上并双面渲染。
- **恢复默认照片**：回到内置的 32 张示例照片。
- **手势控制（可选）**：握拳聚合、张开手掌散开、手掌左右移动旋转；需摄像头权限与网络。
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
