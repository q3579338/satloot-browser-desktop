import React from 'react';
export default function RuntimeStatus({version}) {
  return <div className="tip"><strong>Google Chrome</strong><p>Chromium {version} · 固定版本</p><p className="muted">可选原生兼容或 SATLOOT 指纹保护，画布、WebGL 图像和音频保护可分别设置。手动操作与隔离后台沿用同一环境的数据。</p></div>;
}
