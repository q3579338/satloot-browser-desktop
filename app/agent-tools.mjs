import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, basename } from "node:path";
import { browserTools, readOnlyTools, validate } from "./agent-tool-schema.mjs";
import ownerScopeModule from './agent-owner.cjs';
const { ownerProject } = ownerScopeModule;
const leaseKey = c => JSON.stringify([c.runId, c.profileId, c.ownerScope ? ownerProject(c.profileId) : c.projectId, c.taskId || '*']);
const sameScope = (a, b) => a.runId === b.runId && a.profileId === b.profileId && a.ownerScope === b.ownerScope && (a.ownerScope || a.projectId === b.projectId);
export { browserTools };
export class BrowserTools {
  constructor(file, { invoke, localOwner = false,lifetime,handoffId } = {}) {
    if (!isAbsolute(file) || basename(file) !== "browserctl.cjs")
      throw Error("浏览器工具路径不正确");
    this.file = realpathSync(file);
    if (!statSync(this.file).isFile()) throw Error("浏览器工具不可用");
    this.invoke = invoke || this.execute.bind(this);
    this.active = new Set();
    this.leases = new Map();
    this.tools = browserTools;
    this.cache = null;
    this.localOwner = localOwner === true;
    this.lifetime=lifetime;this.handoffId=handoffId;
  }
  async execute(args, payload, meta = {}) {
    // The marker is not a credential. Optional recipe metadata travels only
    // through stdin; direct legacy CLI run/stop never wait for terminal input.
    if(payload&&['run','stop'].includes(args[0]))args=[...args,'--internal-input'];
    const env = { ...process.env };
    for (const k of [
      "SATLOOT_BROWSER_QA",
      "SATLOOT_BROWSER_TEST_ROOT",
      "SATLOOT_BROWSER_QA_NETWORK",
      "ELECTRON_RUN_AS_NODE",
    ])
      delete env[k];
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          this.file,
          ...args,
          ...(meta.callId
            ? [
                "--tool-call-id",
                meta.callId,
                "--tool-call",
                meta.tool,
                "--metric-project",
                meta.projectId || "",
              ]
            : []),
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env },
      );
      let out = "",
        size = 0;
      const timer = setTimeout(() => {
        child.kill();
        reject(Error("浏览器调用超时，请核对实际状态，勿重复执行"));
      }, 195000);
      child.stdout.on("data", (b) => {
        size += b.length;
        if (size > 1024 * 1024) {
          child.kill();
          return;
        }
        out += b;
      });
      child.stderr.resume();
      child.on("error", () => {
        clearTimeout(timer);
        reject(Error("本机浏览器工具未能启动"));
      });
      child.on("close", () => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(Error("本机控制接口未返回可读结果"));
        }
      });
      child.stdin.end(payload ? JSON.stringify(payload) : undefined);
    });
  }
  async handle(params, run) {
    const start = performance.now(),
      meta = {
        callId: randomUUID(),
        tool: params.tool,
        projectId: run?.projectId,
      };
    const result = await this.handleScoped(params, run, (args, payload) =>
      this.invoke(args, payload, meta),
    );
    return {
      ...result,
      timing: {
        ...result.timing,
        aiToolMs: Math.round(performance.now() - start),
        toolCalls: 1,
      },
    };
  }
  async handleScoped(params, run, invoke) {
    if (params.namespace !== "satloot_browser")
      throw Error("此浏览器工具未注册");
    const tool = params.tool,
      args = params.arguments;
    validate(tool, args);
    if (!run || run.interrupted || (!run.projectId && !this.localOwner)) throw Error("当前任务已结束");
    const ownerScope = this.localOwner && !run.projectId;
    const useCurrent = tool === 'start_task' && !args.profileId;
    if (useCurrent && !ownerScope) throw Error('项目任务请使用原来绑定的环境');
    let control;
    if (useCurrent) {
      if (run.mode !== 'workspaceWrite') throw Error('本轮为只读检查，不能开始任务');
      control = await invoke(['control-context', '--owner']);
      if (control?.ok === false) return control;
      if (!control?.currentEnvironment) return {ok:false,code:'CURRENT_ENVIRONMENT_REQUIRED',error:'请先在 SATLOOT 选中一个环境，再开始任务'};
      if (!control.canUseCurrent) return {ok:false,code:'ENVIRONMENT_BUSY',error:'已有环境正在执行或等待处理；请继续原任务，或明确指定环境排队',busyEnvironments:control.busyEnvironments};
    }
    if (
      !this.cache ||
      Date.now() - this.cache.at > 2000 ||
      tool === "list_profiles"
    )
      this.cache = { at: Date.now(), value: await invoke(["list", ...(ownerScope ? ["--owner"] : [])]) };
    const profiles = (this.cache.value.profiles || [])
      .filter((p) => ownerScope || (p.projectIds || [p.projectId]).includes(run.projectId))
      .map((p) => ({
        ...p,
        tasks: (p.tasks || []).filter((t) => t.projectId === (ownerScope ? ownerProject(p.id) : run.projectId)),
      }));
    if (tool === "list_profiles")
      return { profiles, projects: ownerScope ? (this.cache.value.projects || []) : [run.projectId], scope: ownerScope ? 'owner' : 'workspace', ...(ownerScope ? {controlContext:this.cache.value.controlContext} : {}) };
    if ((!readOnlyTools.has(tool) || args.userResume === true) && run.mode !== "workspaceWrite")
      throw Error("本轮为只读检查，不能操作环境");
    const p = useCurrent ? control.currentEnvironment : profiles.find((p) => p.id === args.profileId);
    if (!p) throw Error("环境未绑定当前项目");
    if (
      tool === "run_recipe" &&
      !p.recipes.some(
        (r) => r.id === args.recipeId && r.enabled && r.allowWorkspace,
      )
    )
      throw Error("流程未启用或未允许工作台调用");
    if (run.interrupted) throw Error("任务已中断");
    const runId=run.id || 'local-codex';
    const passiveTool=['tabs','tasks','metrics','inspect','read_page','files','downloads'].includes(tool);
    const binding=tool==='open_profile'?null:await this.lifetime?.binding({scope:ownerScope?'owner':'workspace',handoffId:this.handoffId,recovery:passiveTool||tool==='start_task'||tool==='resume_task',allowStart:run.mode==='workspaceWrite'&&(!readOnlyTools.has(tool)||tool==='resume_task'),passive:passiveTool});
    const owner = binding?.owner||runId,
      lease = {runId,backendOwner:owner,binding,profileId:p.id, projectId:run.projectId, ownerScope, taskId:args.taskId || null},
      scopeArgs = ownerScope ? ['--owner'] : ['--project', run.projectId],
      agent = (method, input = {}) =>
        invoke(["agent", "--profile", p.id, ...scopeArgs, ...(useCurrent && method === 'start_task' ? ['--current'] : [])], {
          method,
          input,
          owner,
          mode: this.lifetime&&!binding&&passiveTool?'readOnly':run.mode,
          ...(binding?{__ownerSession:binding.ownerSession}:{}),
        });
    if (tool === "release") {
      const result = await agent("release", { taskId: args.taskId });
      if (result?.ok !== false) {
        for (const [key, current] of this.leases)
          if (sameScope(current, lease) && (!args.taskId || current.taskId === args.taskId)) this.leases.delete(key);
      }
      return result;
    }
    if (tool === "open_profile")
      return invoke(["open", "--profile", p.id, ...scopeArgs]);
    if (tool === "run_recipe") {
      // A recipe requires exclusive environment access. Never silently release
      // another page to make room; the runtime checks active leases itself.
      const c = {
        runId,
        clientJobId:randomUUID(),owner,binding,
        profileId: p.id,
        recipeId: args.recipeId,
        projectId: run.projectId,
        ownerScope,
      };
      this.active.add(c);
      try {
        return await invoke([
          "run",
          "--profile",
          p.id,
          ...scopeArgs,
          "--recipe",
          args.recipeId,
        ],{owner,clientJobId:c.clientJobId,...(binding?{__ownerSession:binding.ownerSession}:{})});
      } finally {
        this.active.delete(c);
      }
    }
    const { profileId, ...input } = args;
    let method = { read_page: "inspect", perform: "act" }[tool] || tool;
    if (tool === "save_recipe") {
      input.id = input.recipeId || undefined;
      delete input.recipeId;
    }
    if (tool === "act" && input.action === "check")
      input.checked = input.value === "true";
    const pendingKey = input.taskId ? leaseKey(lease) : leaseKey({...lease, taskId:'pending:' + randomUUID()});
    this.leases.set(pendingKey, lease);
    try {
      const result = await agent(method, input);
      if (!input.taskId) {
        this.leases.delete(pendingKey);
        const resolved = {...lease, taskId:result?.taskId || result?.task?.id || result?.state?.taskId || null};
        this.leases.set(leaseKey(resolved), resolved);
      }
      return result;
    } catch (error) {
      if (!input.taskId) {
        // A task may have been created before a response was lost/cancelled.
        // Retain this exact owner/project scope for connection-end cleanup.
        this.leases.delete(pendingKey);
        this.leases.set(leaseKey(lease), lease);
      }
      throw error;
    }
  }
  async cancelPending(runId) {
    await Promise.allSettled(
      [...this.active]
        .filter((c) => c.runId === runId)
        .map((c) =>
          this.invoke([
            "stop",
            "--profile",
            c.profileId,
            ...(c.ownerScope ? ['--owner'] : ['--project', c.projectId]),
            "--recipe",
            c.recipeId,
          ],{owner:c.owner,clientJobId:c.clientJobId,...(c.binding?{__ownerSession:c.binding.ownerSession}:{})}),
        ),
    );
  }
  async cancel(runId) {
    await this.cancelPending(runId);
    return this.release(runId);
  }
  async disconnect(runId) {
    // Called only after transport EOF and after its dispatched calls settle.
    // Do not use normal release: pending wallet UI must keep its reservation.
    return this.release(runId, 'disconnect');
  }
  async release(runId, method = 'release') {
    const scopes = new Map();
    for (const c of this.leases.values()) {
      if (c.runId === runId) scopes.set(leaseKey({...c, taskId:null}), c);
    }
    const results=await Promise.allSettled(
      [...scopes.values()]
        .map(async c => {
          const result = await this.invoke(
            ["agent", "--profile", c.profileId, ...(c.ownerScope ? ['--owner'] : ['--project', c.projectId])],
            {
              method,
              owner: c.backendOwner||runId,
              input: {},
              mode: "workspaceWrite",
              ...(c.binding?{__ownerSession:c.binding.ownerSession}:{}),
            },
          );
          if (result?.ok !== false)
            for (const [key, current] of this.leases) if (sameScope(current, c)) this.leases.delete(key);
          return result;
        }),
    );
    const failed=results.find(r=>r.status==='rejected'||r.value?.ok===false);
    return failed?{ok:false,code:failed.value?.code||failed.reason?.code||'OWNER_DETACH_INCOMPLETE',error:'原任务清理尚未完成，请核对连接和任务；没有重放操作'}:{ok:true};
  }
}
