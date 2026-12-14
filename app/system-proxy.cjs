// With no explicit override Chrome already uses the operating system's proxy
// resolver. Keep its PAC, automatic discovery, per-scheme and bypass rules.
// Flattening registry ProxyServer into one URL silently changed those rules.
// Explicit per-profile proxies and V2Ray routes are selected by the caller and
// never fall back to this branch when their connection fails.
function systemProxy(){return {source:'system',native:true};}
module.exports={systemProxy};
