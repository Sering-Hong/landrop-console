# LanDrop 局域网传输控制台（Windows / Linux / Android）

一款专为同 Wi-Fi 下手机与电脑互传**无损照片、大文件、文字与链接**打造的开源控制台，结合了 **微信文件传输助手的顺手体验**、**多对话分类管理** 以及 **LocalSend 式的局域网设备命名与长期信任机制**。

## 核心特性

- **同 Wi-Fi 满速直连**：纯局域网传输，不经过任何云端，原图无压缩，单文件最高支持 4GB。
- **一次扫码，永久免密**：手机扫码（或输入电脑地址 + 6 位配对码）完成一次信任配对后长期记住设备，下次打开直接免密直连；电脑端可查看在线设备、重命名或撤销信任。
- **多对话 + 分类管理**：自由新建多个对话、自定义名称与图标、按分类标签筛选、置顶、全局搜索消息与文件名，每个对话的文件自动分文件夹保存在电脑本地。
- **仿微信顺手操作**：电脑端支持 `Ctrl+V` 粘贴截图、拖拽多文件、一键打开本地目录；手机端支持多选原图/视频直传、实时传输进度与速率显示、原图灯箱预览、跨对话转发、对话文件库。
- **全平台客户端支持**：
  - **Windows**：安装版 `.exe`（NSIS）与免安装绿色便携版 `.exe`
  - **Linux**：`.AppImage` 与 `.deb` 安装包
  - **Android**：原生 `.apk` 客户端（同时支持手机浏览器免装 App 扫码 + PWA 添加到主屏幕）

## 打包与发布

### 自动三端构建（GitHub Actions）
推送版本号标签（如 `git tag v1.0.0 && git push origin v1.0.0`），或在 GitHub 仓库的 **Actions -> Build & Release** 手动触发，系统会自动编译并发布以下全部安装包到 **GitHub Releases**：
- `LanDrop-Console-1.0.0-Windows-x64-Setup.exe`
- `LanDrop-Console-1.0.0-Windows-x64-Portable.exe`
- `LanDrop-Console-1.0.0-Linux-x64.AppImage`
- `LanDrop-Console-1.0.0-Linux-x64.deb`
- `LanDrop-Console-Android.apk`

### 本地开发与打包命令

```bash
# 安装依赖
npm install
npm --prefix web install

# 启动桌面客户端（开发）
npm run dev:electron

# 仅启动本地后台服务（电脑浏览器访问 http://127.0.0.1:17890）
npm run build:web && npm start

# 本地打包 Linux (.AppImage / .deb)
npm run pack:linux

# 本地打包 Windows (.exe，建议在 Windows 环境下运行)
npm run pack:win

# 运行后端集成测试
npm test
```
