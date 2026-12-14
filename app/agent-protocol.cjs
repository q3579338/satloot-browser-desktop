const METHODS = [
  "tabs",
  "close_tab",
  "navigate",
  "inspect",
  "act",
  "release",
  "disconnect",
  "save_recipe",
  "tasks",
  "start_task",
  "resume_task",
  "bind_tab",
  "batch",
  "wait_for",
  "upload",
  "files",
  "downloads",
  "screenshot",
  "dialog",
  "metrics",
];
const READ_ONLY = [
  "tabs",
  "inspect",
  "release",
  "disconnect",
  "tasks",
  "resume_task",
  "files",
  "downloads",
  "metrics",
];
const ERROR_MESSAGES = {
  CONNECTION_FAILED: "本机浏览器控制连接失败",
  TAB_BUSY: "标签正在由另一任务使用",
  TAB_CLOSED: "标签已关闭",
  NAVIGATION_TIMEOUT: "导航或加载超时",
  LOGIN_EXPIRED: "账号需要重新登录",
  STALE_OBSERVATION: "页面已变化，需要重新读取",
  BUSINESS_ERROR: "网站返回业务错误",
  NO_CONFIRMATION: "操作尚未得到成功确认",
  RETRY_BLOCKED: "没有新证据，已停止重复尝试",
};
function assertMode(method, input, mode) {
  if(input?.userResume!==undefined&&(method!=='resume_task'||typeof input.userResume!=='boolean'))
    throw Object.assign(Error('交还操作权参数只能用于恢复原任务'),{code:'INVALID_ARGUMENT'});
  if(mode==='readOnly'&&input?.userResume===true)
    throw Object.assign(Error('只读任务不能交还 AI 操作权'),{code:'READ_ONLY'});
  if (mode === "readOnly" && !READ_ONLY.includes(method))
    throw Object.assign(Error("当前为只读任务，不能操作网页"), {
      code: "READ_ONLY",
    });
  if (mode === "readOnly" && (input?.newTab || input?.url))
    throw Object.assign(Error("只读任务不能新建或导航标签"), {
      code: "READ_ONLY",
    });
}
module.exports = { METHODS, READ_ONLY, ERROR_MESSAGES, assertMode };
