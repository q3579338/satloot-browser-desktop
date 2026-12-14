'use strict';
const crypto = require('node:crypto');
const {credentialWallets} = require('./credential-wallet.cjs');
const {assessWalletRequest} = require('./wallet-approval-policy.cjs');
const {walletReviewSnapshot} = require('./wallet-review-snapshot.cjs');
const {walletPendingDiagnostic} = require('./wallet-pending-diagnostic.cjs');
const failure = (code,message) => Object.assign(Error(message),{code});
function createWalletApproval({context,profile,pageForId,signatureTrust=null}) {
  const sessions = new WeakMap();
  async function read(page, options, reader=walletReviewSnapshot) {
    let client = sessions.get(page);
    if (!client) { client = await context.newCDPSession(page); sessions.set(page,client); }
    const response = await client.send('Runtime.evaluate',{expression:'('+reader.toString()+')('+JSON.stringify(options)+')',awaitPromise:true,returnByValue:true,timeout:2500});
    if (response.exceptionDetails) throw failure('WALLET_REVIEW_UNAVAILABLE','钱包请求暂不可读，未自动确认');
    return response.result.value;
  }
  const origins=task=>(task?.pageIds || [task?.pageId]).map(id=>pageForId(id)).filter(p=>p&&!p.isClosed()).map(p=>p.url()).filter(url=>/^https?:/.test(url));
  const installedFor=page=>{try{const u=new URL(page.url());return credentialWallets(profile).find(w=>u.protocol==='chrome-extension:'&&u.host===w.chromeId);}catch{return null;}};
  function assess(review,task){
    let setting=null;try{if(task?.projectId&&review?.button?.intent!=='reject')setting=signatureTrust?.get(task.projectId);}catch{return {decision:'verify',reason:'本机项目签名设置暂不可核实，未自动确认',scopeCode:'TRUST_STATE_UNAVAILABLE'};}
    return assessWalletRequest(review,{allowedOrigins:origins(task),projectId:task?.projectId,signatureTrust:setting});
  }
  const evaluateWalletPolicy=async function({task,page,action={},approval={}}) {
    if (!page || page.isClosed() || action.action !== 'click') return null;
    let u;try {u=new URL(page.url());} catch {return null;}
    const installed = credentialWallets(profile).find(w => u.protocol === 'chrome-extension:' && u.host === w.chromeId);
    if (!installed) return null;
    if (installed.provider !== 'metamask') return {decision:'verify',reason:'此钱包的请求解析尚未接入自动确认'};
    const options = {extensionId:installed.chromeId,label:approval.name,selector:action.selector||action.target?.selector,controlIntent:'target'};
    let review;
    try {review=await read(page,options);} catch {return {decision:'verify',reason:'钱包请求暂不可读，未自动确认'};}
    const decision = assess(review,task);
    const r=review?.request;
    const encodedTarget=r?.data&&/^0x(?:a9059cbb|095ea7b3|a22cb465)0{24}[0-9a-f]{104}$/i.test(r.data)?'0x'+r.data.slice(34,74):null;
    const walletSummary=r?{origin:r.origin,chainId:r.chainId,from:r.from,to:r.data?.startsWith('0xa9059cbb')?encodedTarget:r.to,spender:r.typedData?.message?.spender||(decision.kind==='approval'?encodedTarget:undefined),
      kind:decision.kind||r.kind,requestKind:r.kind,controlIntent:review.button?.intent||'confirm',message:r.kind==='personal_sign'&&review.button?.intent!=='reject'?String(r.message||'').slice(0,12000):null,usd:decision.usd,maximumFeeUsd:decision.maximumFeeUsd,unlimited:decision.unlimited===true,scopeCode:decision.scopeCode||null,signatureScope:decision.signatureScope||null,projectSignatureTrusted:decision.projectSignatureTrusted===true}:null;
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(review)).digest('hex');
    const reviewedAt = Date.now();
    let attempted=false;
    if (!review?.request || review.error) return {...decision,fingerprint,manualOnly:true};
    return {...decision,fingerprint,walletSummary,perform:async({deadlineAt,signal,assertActive,confirmedFingerprint}={}) => {
      if (decision.decision !== 'auto' && confirmedFingerprint !== fingerprint) throw failure('AUTHORIZATION_REQUIRED',decision.reason);
      if(attempted)throw failure('WALLET_ALREADY_ATTEMPTED','此请求已尝试确认，请重读实际状态；不会重复点击');
      attempted=true;
      assertActive?.();
      if (signal?.aborted) throw failure('REQUEST_CANCELLED','钱包操作已取消');
      const end = Math.min(Number(deadlineAt || action.deadlineAt || reviewedAt+10000),reviewedAt+10000);
      if (!Number.isFinite(end) || Date.now()>=end) throw failure('REQUEST_EXPIRED','钱包确认已过期，未点击');
      if (page.isClosed() || new URL(page.url()).host !== installed.chromeId) throw failure('STALE_OBSERVATION','钱包页面已变化');
      const dispatch=async()=>{
        assertActive?.();
        // The task may have navigated since the first assessment. This check
        // and the wallet's own atomic request comparison both remain required.
        const latest=assess(review,task);
        if(decision.projectSignatureTrusted&&(!latest.projectSignatureTrusted||latest.trustRevision!==decision.trustRevision))throw failure('PROJECT_TRUST_CHANGED',latest.reason||'项目签名信任已变化，未确认');
        if(!origins(task).some(value=>{try{return new URL(value).origin===new URL(r.origin).origin;}catch{return false;}}))throw failure('WALLET_ORIGIN_CHANGED','请求网站已不属于当前任务，未确认');
        return read(page,{...options,controlIntent:review.button.intent,expected:JSON.stringify(review),deadlineAt:end});
      };
      const result=decision.projectSignatureTrusted
        ? await signatureTrust.authorize(task.projectId,decision.trustRevision,{requestId:r.id,origin:r.origin,chainId:r.chainId,from:r.from,kind:r.kind},dispatch)
        : await dispatch();
      if (result?.applied !== true) throw failure('WALLET_REVIEW_CHANGED',result?.error || '钱包确认未执行，请重新读取');
      return {...result,policyReason:decision.reason};
    }};
  };
  evaluateWalletPolicy.diagnose=async({task,page})=>{
    if(!page||page.isClosed())return null;
    const installed=installedFor(page);if(!installed)return null;
    if(installed.provider!=='metamask')return {available:false,code:'WALLET_ADAPTER_UNSUPPORTED',hasPending:null,pendingCount:null,reason:'此钱包的待签诊断尚未接入'};
    let diagnostic;try{diagnostic=await read(page,{extensionId:installed.chromeId},walletPendingDiagnostic);}catch{return {available:false,code:'WALLET_STATE_UNAVAILABLE',hasPending:null,pendingCount:null,reason:'钱包状态暂不可读，不能认定没有待签'};}
    let trust;try{trust=signatureTrust?.get(task.projectId)||{trusted:false};}catch{trust={trusted:false,error:true};}
    const out={...diagnostic,projectId:task.projectId,projectSignatureTrusted:trust.trusted===true,trustStateAvailable:!trust.error};
    if(diagnostic?.pendingCount===1){
      try{const review=await read(page,{extensionId:installed.chromeId}),policy=review?.request?.id===diagnostic.requests?.[0]?.requestId?assess(review,task):{decision:'verify',scopeCode:'REQUEST_REVIEW_CHANGED',reason:review?.error||'待签请求已变化，请重新读取'};
        out.walletContext=review?.walletContext||null;
        out.policy={decision:policy.decision,reason:policy.reason,scopeCode:policy.scopeCode||null,signatureScope:policy.signatureScope||null};
        if(review?.request?.id===diagnostic.requests?.[0]?.requestId&&review.button&&!review.error)
          out.confirmationControl={name:review.button.label,selector:'button[data-testid="'+review.button.testId+'"]'};
      }catch{out.policy={decision:'verify',scopeCode:'REQUEST_REVIEW_UNAVAILABLE',reason:'待签请求存在，但当前确认页尚不可核实'};}
    }
    return out;
  };
  // Observe only wallet UI already belonging to this task. A same-origin
  // pending request in another group's wallet never grants access or a lease.
  evaluateWalletPolicy.discover=async({task,page})=>{
    let source;try{source=new URL(page.url());}catch{return {state:'unavailable',candidates:[]};}
    if(!/^https?:$/.test(source.protocol))return null;
    const pages=[...new Set((task.pageIds||[]).map(pageForId).filter(p=>{
      if(!p||p.isClosed())return false;const installed=installedFor(p);if(!installed)return false;
      // Native catalog grants need not be present in profile.extensions. Keep
      // background/offscreen documents out using the installed UI route too.
      return installed.provider!=='metamask'||/^\/(?:home|notification(?:-init)?|sidepanel|popup(?:-init)?)\.html$/.test(new URL(p.url()).pathname);
    }))];
    if(pages.length>8)return {state:'ambiguous',reason:'本任务的钱包界面过多，未选择确认目标',candidates:[]};
    const candidates=[];let unavailable=false,mismatch=false;
    for(const walletPage of pages){
      const walletUrl=walletPage.url();
      const diagnostic=await evaluateWalletPolicy.diagnose({task,page:walletPage});
      if(walletPage.isClosed()||walletPage.url()!==walletUrl){unavailable=true;continue;}
      if(!diagnostic?.available){unavailable=true;continue;}
      const matches=(diagnostic.requests||[]).filter(r=>r.origin===source.origin);
      if(!matches.length){if(diagnostic.hasPending===true)mismatch=true;continue;}
      candidates.push({page:walletPage,diagnostic:{...diagnostic,requests:matches}});
    }
    return {state:candidates.length?'found':unavailable?'unavailable':mismatch?'origin-mismatch':pages.length?'no-matching-request':'no-bound-wallet',candidates};
  };
  return evaluateWalletPolicy;
}
module.exports={createWalletApproval};
