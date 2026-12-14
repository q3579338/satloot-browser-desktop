# Third-party components in the Windows distribution

The SATLOOT application license covers the project's own application code. Keep the original notices and license files for the components below when redistributing them.

- Electron 45.0.0 is distributed with its LICENSE and LICENSES.chromium.html in the portable folder. [Electron release](https://github.com/electron/electron/releases/tag/v45.0.0)
- SATLOOT Chromium 156.0.8078.48 is built on [Chromium d0c02bf](https://chromium.googlesource.com/chromium/src/+/d0c02bfad08ec92a6ffcf989e53cd995e6381a4c/). See the browser's `resources/app/vendor/satloot-chromium/licenses/` for Chromium-LICENSE.txt, CHROMIUM_THIRD_PARTY_CREDITS.html, SATLOOT-BSD-3-Clause.txt and FONT_SOURCES.json. The [patch inventory](https://github.com/q3579338/satloot-browser-desktop/blob/main/kernel-development/series.json) identifies the SATLOOT modifications. Noto fonts retain their individual SIL Open Font Licenses under `satloot-fonts/noto-basic-v1`.
- [sing-box 1.14.3](https://github.com/SagerNet/sing-box/releases/tag/v1.14.3) by SagerNet runs as a separate, unmodified program. See LICENSE and GPL-3.0.txt under `resources/app/vendor/sing-box/`. [Corresponding source](https://github.com/SagerNet/sing-box/tree/v1.14.3) and [source archive](https://github.com/q3579338/satloot-browser-desktop/releases/download/v0.7.94/sing-box-v1.14.3.tar.gz). The upstream distribution includes libcronet.dll. Retain the upstream licensing and build notices.
- React and React DOM 19.2.0 (MIT) and Lucide React 0.468.0 (ISC) are bundled into the UI. See `resources/app/vendor/licenses/`.
- Playwright Core 1.64.1 includes LICENSE, NOTICE and ThirdPartyNotices.txt under `resources/app/node_modules/playwright-core/`.

No Google Chrome, MetaMask, Binance Wallet or UniSat installation is bundled with this build. Product names are owned by their respective holders.
