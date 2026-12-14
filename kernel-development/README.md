# SATLOOT Chromium 补丁

本目录包含 0.7.94 公开版所用内核的 30 个增量补丁、应用顺序、SHA-256、上游版本和构建参数。它们也对应 SATLOOT Lite 0.3.1 中相同的内核。上游 Chromium 保留 [原许可](upstream/LICENSE)，SATLOOT 自有改动沿用 [BSD 3-Clause](LICENSE)。

- 上游为 [Chromium 156.0.8078.48](https://chromium.googlesource.com/chromium/src/+/d0c02bfad08ec92a6ffcf989e53cd995e6381a4c/)，固定提交 `d0c02bfad08ec92a6ffcf989e53cd995e6381a4c`。
- [series.json](series.json) 记录完整补丁顺序。子目录中的 `patches/series` 只列出该子目录的两项。不要按文件名排序。
- 在独立、干净且已同步依赖的 Chromium 源码树上运行 `python scripts/apply-series.py <Chromium 的 src 目录>`。该脚本核对版本与补丁摘要后修改指定源码树，进度写入本目录的 `artifacts/`。如中断，保留源码树与进度记录再重试。
- [args.gn](args.gn) 记录 Windows x64 构建选项。完整编译另需 Chromium 的构建依赖、depot_tools、Windows SDK 和 MSVC。运行包中的 `satloot-fonts/noto-basic-v1` 保留了字体及原许可。
- 重新编译的二进制会有自己的校验值。仓库中的运行时锁定清单只对应当前发行包。未在此次发布中重新编译上游，也未承诺逐字节可复现。
