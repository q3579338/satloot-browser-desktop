// SATLOOT's auditable page-layer Canvas protection. This is not a browser
// engine patch and does not cover workers, WebGL reads, Audio or every realm.
// The config is compiled locally into this closure; no page-visible seed API.
((config)=>{
  'use strict';
  const realmOrigin = typeof __satlootFingerprintOrigin === 'undefined' ? (/^https?:$/.test(location.protocol) ? location.origin : null) : __satlootFingerprintOrigin;
  if(!realmOrigin||!globalThis.HTMLCanvasElement||!globalThis.CanvasRenderingContext2D)return;
  const apply=Reflect.apply,define=Object.defineProperty,descriptor=Object.getOwnPropertyDescriptor;
  const canvasProto=HTMLCanvasElement.prototype,contextProto=CanvasRenderingContext2D.prototype;
  const getContext=canvasProto.getContext,getImageData=contextProto.getImageData,putImageData=contextProto.putImageData;
  const toDataURL=canvasProto.toDataURL,toBlob=canvasProto.toBlob,attributes=contextProto.getContextAttributes;
  const createElement=Document.prototype.createElement,isPrototypeOf=Object.prototype.isPrototypeOf;
  const contexts=new WeakMap(),imul=Math.imul;
  const Offscreen=globalThis.OffscreenCanvas,offProto=Offscreen?.prototype,offContextProto=globalThis.OffscreenCanvasRenderingContext2D?.prototype;
  const offGetContext=offProto?.getContext,offGetImageData=offContextProto?.getImageData,offPutImageData=offContextProto?.putImageData,offAttributes=offContextProto?.getContextAttributes,convertToBlob=offProto?.convertToBlob;
  const offWidth=offProto&&descriptor(offProto,'width')?.get,offHeight=offProto&&descriptor(offProto,'height')?.get;
  const offContexts=new WeakMap();
  let salt=2166136261;
  for(const char of config.seed+'|'+realmOrigin)salt=imul(salt^char.charCodeAt(0),16777619)>>>0;
  function mix(value){value=imul(value^(value>>>16),0x7feb352d);value=imul(value^(value>>>15),0x846ca68b);return (value^(value>>>16))>>>0;}
  function perturb(image){
    const data=image.data;
    // Keep HDR, wide gamut and alpha quantization semantics intact. Opaque
    // RGBA8 values survive PNG encoding without premultiplication rounding.
    if(image.colorSpace!=='srgb'||data.BYTES_PER_ELEMENT!==1)return image;
    for(let i=0;i<data.length;i+=4){
      if(data[i+3]!==255)continue;
      const red=data[i]&254,green=data[i+1]&254,blue=data[i+2]&254;
      const bits=mix(salt^(red<<16)^(green<<8)^blue);
      // Canonical low bits make repeated/overlapping reads consistent and
      // idempotent, even if a caller writes a previous read back to a canvas.
      data[i]=red|(bits&1);data[i+1]=green|((bits>>>1)&1);data[i+2]=blue|((bits>>>2)&1);
    }
    return image;
  }
  function snapshot(canvas){
    const context=contexts.get(canvas);
    if(!context||!canvas.width||!canvas.height)return null;
    if(attributes&&apply(attributes,context,[]).colorSpace!=='srgb')return null;
    const image=perturb(apply(getImageData,context,[0,0,canvas.width,canvas.height]));
    const clone=apply(createElement,document,['canvas']);clone.width=canvas.width;clone.height=canvas.height;
    const target=apply(getContext,clone,['2d',{colorSpace:'srgb'}]);
    apply(putImageData,target,[image,0,0]);return clone;
  }
  function wrap(prototype,name,value){
    const previous=descriptor(prototype,name);if(!previous||!previous.configurable)return;
    define(value,'name',{value:name,configurable:true});define(value,'length',{value:previous.value.length,configurable:true});
    define(prototype,name,{...previous,value});
  }
  wrap(canvasProto,'getContext',({getContext(...args){
    const result=apply(getContext,this,args);
    if(result&&apply(isPrototypeOf,contextProto,[result]))contexts.set(this,result);
    return result;
  }}).getContext);
  wrap(contextProto,'getImageData',({getImageData(...args){
    // Native conversion/validation runs once, including coercion side effects,
    // negative sizes, optional settings and cross-origin SecurityError.
    return perturb(apply(getImageData,this,args));
  }}).getImageData);
  wrap(canvasProto,'toDataURL',({toDataURL(...args){
    // The original export validates the receiver, arguments and origin. Its
    // actual MIME type also avoids coercing a caller's type argument twice.
    const original=apply(toDataURL,this,args),match=/^data:(image\/[^;,]+);base64,/.exec(original);
    if(!match)return original;
    let clone;try{clone=snapshot(this);}catch{return original;}
    return clone?apply(toDataURL,clone,[match[1],typeof args[1]==='number'?args[1]:undefined]):original;
  }}).toDataURL);
  wrap(canvasProto,'toBlob',({toBlob(...args){
    const callback=args[0];
    if(typeof callback!=='function')return apply(toBlob,this,args);
    let clone=null,delivered=false;
    const deliver=blob=>{if(delivered)return;delivered=true;apply(callback,undefined,[blob]);};
    const receive=blob=>{
      if(!clone||!blob)return deliver(blob);
      try{apply(toBlob,clone,[deliver,blob.type,typeof args[2]==='number'?args[2]:undefined]);}
      catch{deliver(blob);}
    };
    const result=apply(toBlob,this,[receive,...args.slice(1)]);
    // Capture before returning: drawing after toBlob() must not alter its
    // asynchronous result. Only our copy is modified, never the live canvas.
    try{clone=snapshot(this);}catch{}
    return result;
  }}).toBlob);
  if(offProto&&offContextProto&&convertToBlob){
    wrap(offProto,'getContext',({getContext(...args){
      const result=apply(offGetContext,this,args);
      if(result&&apply(isPrototypeOf,offContextProto,[result]))offContexts.set(this,result);
      return result;
    }}).getContext);
    wrap(offContextProto,'getImageData',({getImageData(...args){return perturb(apply(offGetImageData,this,args));}}).getImageData);
    wrap(offProto,'convertToBlob',({convertToBlob(...args){
      // Native validates/coerces options once. Capture synchronously, before
      // subsequent drawing. Do not re-read option getters or inspect proxies.
      const original=apply(convertToBlob,this,args);let clone=null;
      try{
        const context=offContexts.get(this),width=apply(offWidth,this,[]),height=apply(offHeight,this,[]);
        if(context&&width&&height&&(!offAttributes||apply(offAttributes,context,[]).colorSpace==='srgb')){
          const image=perturb(apply(offGetImageData,context,[0,0,width,height]));
          if(image.colorSpace==='srgb'&&image.data.BYTES_PER_ELEMENT===1){clone=new Offscreen(width,height);apply(offPutImageData,apply(offGetContext,clone,['2d',{colorSpace:'srgb'}]),[image,0,0]);}
        }
      }catch{}
      // PNG is lossless and ignores quality. Lossy exports remain native so
      // caller quality accessors are never converted a second time.
      return original.then(blob=>clone&&blob.type==='image/png'?apply(convertToBlob,clone,[{type:'image/png'}]):blob);
    }}).convertToBlob);
  }
})(__SATLOOT_FINGERPRINT_CONFIG__);
