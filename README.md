# SATLOOT Browser

Windows 桌面浏览器。把不同项目的网页、任务和浏览器环境分开管理，在本机保留进度。

[下载 Windows x64 便携包](https://github.com/q3579338/satloot-browser-desktop/releases/download/v0.7.94/SATLOOT-Browser-0.7.94-windows-x64.zip) · [版本与校验文件](https://github.com/q3579338/satloot-browser-desktop/releases/tag/v0.7.94) · [Lite 版](https://github.com/q3579338/satloot-browser-lite) · [反馈问题](https://github.com/q3579338/satloot-browser-desktop/issues)

![环境、项目和任务管理功能示意](https://raw.githubusercontent.com/q3579338/satloot-browser-desktop/main/docs/overview.svg)

## 第一次使用

1. 在 Windows 10 或 11 x64 上将完整的 ZIP 解压到一个全新的可写目录，保留所有子目录。GitHub 自动生成的 Source code 压缩包仅供开发。
2. 运行 `启动浏览器.cmd` 显示管理器，首次检查内核文件需要一点时间。
3. 点“新建环境”，填写名称，检查网络与时区并保存。打开环境后可按项目整理页面。通过设置选择下次启动时要打开的环境。

公开版 0.7.94 使用 SATLOOT Chromium 156.0.8078.48，未附带 Google Chrome 和钱包扩展。请保留旧版程序和数据目录，已使用 Google Chrome 的环境仍需原客户端。公开版不会将其转换为另一种内核。

本机用户数据保存在便携目录下的 `data` 中。请勿把使用过的文件夹发给别人。移动、升级或清理文件前，请关闭环境并另行备份数据。本版未签名，不自动更新。仅在自己有权使用的设备、网站和账号上操作。遇到问题请附上系统、版本和复现步骤，避免上传个人资料、登录信息或私钥。

## 从源码构建

应用源码包括 React 界面、Electron 主程序、Windows 辅助程序和可选的本地服务。内核修改见 [30 个有序补丁及版本说明](kernel-development/README.md)。源码树不包含第三方运行程序、Chromium 全量上游、个人数据或测试存档。

准备 Windows x64、Node.js 24、npm、.NET Framework 4.x 的 64 位 C# 编译器及 LLVM-MinGW。先下载同版本便携包，按随附校验文件核对 ZIP 的 SHA-256，并单独解压。以下 PowerShell 命令在源码根目录执行。将示例路径替换为实际目录。

```powershell
npm ci
npx install-electron
npm test
npm run build
$env:LLVM_MINGW_CLANG = 'C:\llvm-mingw\bin\clang.exe'
npm run build:native
npm run runtime -- 'C:\Downloads\SATLOOT-Browser-0.7.94-windows-x64'
npm start
```

`npm run runtime` 只按 [校验清单](scripts/runtime-lock.json) 从指定版本导入 Chromium、字体、网络组件及许可文件，校验失败时停止。它不会复制已有环境。如需只打包、不启动应用，也请执行上面的 Electron 安装命令，跳过最后的 `npm start`。需要生成便携目录时，在干净源码树完成以上构建，关闭应用后执行 `npm run package`。输出在 `release/`，已有输出不会被覆盖。

`npm test` 运行本地单元检查，覆盖启动设置、环境排序、队列、时区确认和公开版组件范围等。不会操作真实浏览器环境。应用构建复用已编译内核，重新编译 Chromium 另需上游源码和对应工具链。

## 许可

SATLOOT 应用自有代码采用 [MIT](LICENSE)。内核补丁目录保留 [BSD 3-Clause](kernel-development/LICENSE)。Chromium、Electron、字体、网络组件等分别沿用原许可，详见 [第三方声明](THIRD-PARTY-NOTICES.md)。
