import React,{useEffect,useRef,useState} from 'react';
import {Globe,Workflow} from 'lucide-react';
import {inputFailureDisposition} from './view-input.mjs';
import {createFrameDecoder} from './frame-decoder.mjs';

// Both surfaces use the same private browser input channel. Password typing
// stays local; no OS input, clipboard reads, or remote logging is used here.
export default function BrowserPageSurface({profileId,pageId,navigationKey='',surface='page',busy=false,connected=true,
  dialog,onError,onNavigate}) {
  const area=useRef(null),image=useRef(null),keyboard=useRef(null),frame=useRef(null);
  const pointer=useRef(null),composing=useRef(false),moveTime=useRef(0),paintPending=useRef(null);
  const identity=profileId+'|'+pageId+'|'+surface+'|'+navigationKey+'|'+connected;
  const liveIdentity=useRef(identity);liveIdentity.current=identity;
  const [ready,setReady]=useState(false),[prompt,setPrompt]=useState('');
  const [syncPrompt,setSyncPrompt]=useState('');
  const [hover,setHover]=useState({cursor:'default',href:''});
  const [pressing,setPressing]=useState(false);
  const label=surface==='extension'?'钱包':'当前网页';
  const command=(name,value={})=>window.satloot.call('browser.command',{
    id:profileId,command:name,value:{surface,pageId,...value}}).then(result=>{
      if(name==='paint'&&result?.code==='VIEW_UNAVAILABLE')throw Error(result.message);
      return result;
    });
  const paint=()=>{
    if(paintPending.current)return paintPending.current;
    const pending=command('paint');paintPending.current=pending;
    return pending.finally(()=>{if(paintPending.current===pending)paintPending.current=null;});
  };

  useEffect(()=>{
    let cancelled=false;
    frame.current=null;setReady(false);setPrompt('');setSyncPrompt('');setHover({cursor:'default',href:''});
    if(!connected||!pageId)return;
    const decoder=createFrameDecoder({
      decode:message=>new Promise((resolve,reject)=>{
        const decoded=new Image();
        decoded.onload=()=>resolve(decoded);decoded.onerror=()=>reject(Error('画面暂时无法解码，请重连画面'));
        decoded.src='data:image/jpeg;base64,'+message.data;
      }),
      commit:(message,decoded)=>{
        if(cancelled||!image.current)return;
        if(decoded.naturalWidth!==message.width||decoded.naturalHeight!==message.height){
          frame.current=null;setSyncPrompt('画面尺寸正在同步，暂时不能点击');return;
        }
        image.current.src=decoded.src;frame.current=message;setReady(true);setSyncPrompt('');
      },
      onError:error=>setSyncPrompt(error.message),
    });
    const off=window.satloot.onView(message=>{
      if(cancelled||message.type!=='view-frame'||message.profileId!==profileId||
        (message.surface||'page')!==surface||message.pageId!==pageId)return;
      decoder.push(message);
    });
    paint().catch(error=>!cancelled&&setSyncPrompt(error.message));
    return()=>{cancelled=true;decoder.close();frame.current=null;off();};
  },[profileId,pageId,surface,connected]);

  // Geometry/input epochs change more often than documents. Keep the last
  // visible picture while disabling its old coordinates until a new one arrives.
  useEffect(()=>{
    if(!connected||!pageId)return;
    if(frame.current?.epoch!==navigationKey)frame.current=null;
    let cancelled=false;
    paint().catch(error=>!cancelled&&setSyncPrompt(error.message));
    const timeout=setTimeout(()=>{if(!cancelled&&!frame.current)setSyncPrompt('画面暂未连接，请重连画面');},8000);
    return()=>{cancelled=true;clearTimeout(timeout);};
  },[profileId,pageId,surface,connected,navigationKey]);

  useEffect(()=>{
    if(!connected||!area.current||!pageId)return;
    let timer,cancelled=false,lastSize='';
    const resize=()=>{
      clearTimeout(timer);
      timer=setTimeout(async()=>{
        const box=area.current?.getBoundingClientRect();if(!box||cancelled)return;
        try{
          const width=Math.max(280,Math.min(2400,Math.round(box.width))),height=Math.max(200,Math.min(1600,Math.round(box.height)));
          const size=width+'x'+height;if(size===lastSize)return;lastSize=size;
          await command('viewport',{width,height});
          if(!cancelled)await paint();
        }catch(error){if(!cancelled)onError(error.message);}
      },120);
    };
    const observer=new ResizeObserver(resize);observer.observe(area.current);resize();
    return()=>{cancelled=true;clearTimeout(timer);observer.disconnect();};
  },[profileId,pageId,surface,connected]);

  function input(value){
    const current=frame.current;if(!current||busy)return;
    command('input',{pageId:current.pageId,epoch:current.epoch,frameAt:current.at,...value})
      .then(result=>{if(result?.pointer&&liveIdentity.current===identity)setHover(result.pointer);})
      .catch(error=>{
        const result=inputFailureDisposition({message:error.message,kind:value.kind,submitted:current,
          latest:frame.current,sameNavigation:liveIdentity.current===identity});
        if(result.action==='error')onError(result.message);
        if(result.action==='refresh'){
          frame.current=null;setSyncPrompt(result.prompt);
          paint().catch(e=>liveIdentity.current===identity&&setSyncPrompt(e.message));
        }
      });
  }
  function point(event){
    const box=image.current?.getBoundingClientRect(),current=frame.current;
    if(!box||!current||!box.width||!box.height)return null;
    const scale=Math.min(box.width/current.width,box.height/current.height);
    const x=(event.clientX-box.left-(box.width-current.width*scale)/2)/scale;
    const y=(event.clientY-box.top-(box.height-current.height*scale)/2)/scale;
    return x>=0&&y>=0&&x<current.width&&y<current.height?{x,y}:null;
  }
  function down(event){
    if(busy)return;const pos=point(event);if(!pos)return;
    event.preventDefault();keyboard.current?.focus({preventScroll:true});
    pointer.current=event.pointerId;setPressing(true);image.current.setPointerCapture(event.pointerId);
    input({kind:'down',...pos,button:event.button===2?'right':event.button===1?'middle':'left',clickCount:event.detail===2?2:1});
  }
  function up(event){
    if(pointer.current!==event.pointerId)return;
    const pos=point(event);if(pos)input({kind:'up',...pos,button:event.button===2?'right':event.button===1?'middle':'left',clickCount:event.detail===2?2:1});
    pointer.current=null;setPressing(false);
  }
  function move(event){
    if(Date.now()-moveTime.current<35)return;moveTime.current=Date.now();
    const pos=point(event);if(pos)input({kind:'move',...pos});
  }
  function keys(event){
    if(busy){event.preventDefault();return;}
    if(event.isComposing||composing.current)return;
    const modified=event.ctrlKey||event.metaKey;
    if(surface==='page'&&modified&&event.key.toLowerCase()==='l'){
      event.preventDefault();document.querySelector('[aria-label="网页地址"]')?.focus();return;
    }
    if(surface==='page'&&modified&&['t','r'].includes(event.key.toLowerCase())){
      event.preventDefault();onNavigate?.(event.key.toLowerCase()==='t'?'new':'reload');return;
    }
    if(modified&&event.key.toLowerCase()==='v')return;
    if(['Enter','Tab','Backspace','Delete','Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)||modified&&/^[a-z]$/i.test(event.key)){
      event.preventDefault();input({kind:'key',key:event.key,modifiers:[event.ctrlKey?'Control':null,
        event.metaKey?'Meta':null,event.altKey?'Alt':null,event.shiftKey?'Shift':null].filter(Boolean)});
    }
  }
  return <div className={'browser-surface '+(surface==='extension'?'extension-surface':'page-surface')}
    ref={area} aria-label={label+'画面'} onContextMenu={e=>e.preventDefault()}
    onWheel={e=>{const pos=point(e);if(pos)input({kind:'wheel',...pos,deltaX:e.deltaX,deltaY:e.deltaY});}}>
    <img ref={image} draggable="false" alt={surface==='extension'?'当前环境中的官方钱包界面':'当前环境中的实时网页'}
      style={{cursor:busy?'wait':hover.cursor||'default'}}
      className={(ready?'web-frame':'web-frame waiting')+(pressing?' pressing':'')} onPointerDown={down} onPointerUp={up}
      onPointerMove={move} onPointerLeave={()=>setHover({cursor:'default',href:''})} onPointerCancel={()=>{pointer.current=null;setPressing(false);}}/>
    <textarea ref={keyboard} className="web-keyboard" aria-label={label+'键盘输入'} autoComplete="off"
      autoCorrect="off" autoCapitalize="off" spellCheck="false" onKeyDown={keys}
      onCompositionStart={()=>{composing.current=true;}}
      onCompositionEnd={e=>{composing.current=false;if(e.data)input({kind:'text',text:e.data});e.currentTarget.value='';}}
      onInput={e=>{if(composing.current)return;const value=e.currentTarget.value;e.currentTarget.value='';if(value)input({kind:'text',text:value});}}
      onPaste={e=>{e.preventDefault();const text=e.clipboardData.getData('text/plain');if(text)input({kind:'text',text});}}/>
    {!ready&&<div className="view-placeholder"><Globe size={30}/><p>{syncPrompt||'正在显示'+label+'…'}</p></div>}
    {syncPrompt&&<div className="view-sync-status" role="status"><span>{syncPrompt}</span><button onClick={()=>paint().catch(e=>setSyncPrompt(e.message))}>重连画面</button></div>}
    {ready&&hover.href&&<div className="browser-link-status">{hover.href}</div>}
    {busy&&<div className="automation-shield"><Workflow size={15}/><span>{surface==='extension'?'AI 任务进行中，钱包仅查看':'AI 正在使用此标签，手动输入已暂停'}</span></div>}
    {dialog&&<div className="page-dialog"><strong>{dialog.type==='alert'?'网页提示':'网页询问'}</strong>
      <p>{dialog.message}</p>{dialog.type==='prompt'&&<input aria-label="网页弹窗输入" value={prompt} onChange={e=>setPrompt(e.target.value)}/>}
      <div><button disabled={busy} onClick={()=>command('dialog',{dialogId:dialog.id,accept:false}).catch(e=>onError(e.message))}>取消</button>
        <button disabled={busy} className="primary" onClick={()=>command('dialog',{dialogId:dialog.id,accept:true,text:prompt}).catch(e=>onError(e.message))}>确定</button></div></div>}
  </div>;
}
