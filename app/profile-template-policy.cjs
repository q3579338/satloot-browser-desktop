'use strict';
const CLAUDE_HOME='https://claude.ai/';
function assertClaudeProfile(profile,{launch=false}={}){
 if(profile.template!=='claude')return;
 if(profile.fingerprint?.mode!=='kernel')throw Error('CLAUDE 必须使用 SATLOOT 原生指纹，请创建独立的原生指纹环境');
 if(!profile.proxyId&&!profile.proxy?.server&&!profile.route?.uri)throw Object.assign(Error('CLAUDE 必须明确选择代理线路或填写代理，不能使用直连或跟随系统代理'),{code:'NETWORK_PROXY_REQUIRED'});
 if(launch&&(!profile.fingerprint.native?.virtualHardware||profile.extensions?.some(extension=>extension.enabled)))throw Error('此 CLAUDE 环境使用旧配置或含扩展，请按新规则重新创建；原数据保留');
}
function templateBrowserArguments(profile){return profile.template==='claude'?['--disable-extensions']:[];}
module.exports={CLAUDE_HOME,assertClaudeProfile,templateBrowserArguments};
