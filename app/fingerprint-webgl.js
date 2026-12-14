// SATLOOT page-layer readback protection, not a GPU/browser-engine patch.
// Window HTML/Offscreen canvas default-framebuffer RGBA8 reads only.
// Workers, PBOs, custom framebuffers, HDR and complex PACK layouts stay native.
((config)=>{
  'use strict';
  const realmOrigin = typeof __satlootFingerprintOrigin === 'undefined' ? (/^https?:$/.test(location.protocol) ? location.origin : null) : __satlootFingerprintOrigin;
  if(!realmOrigin||!globalThis.HTMLCanvasElement||!globalThis.CanvasRenderingContext2D)return;
  const apply=Reflect.apply,define=Object.defineProperty,descriptor=Object.getOwnPropertyDescriptor;
  const getPrototypeOf=Object.getPrototypeOf,isPrototypeOf=Object.prototype.isPrototypeOf;
  const canvasProto=HTMLCanvasElement.prototype,contextProto=CanvasRenderingContext2D.prototype;
  // These may be the preceding Canvas module's wrappers. The canonical low
  // bits below are idempotent, so Canvas and WebGL can also be enabled alone.
  const getContext=canvasProto.getContext,toDataURL=canvasProto.toDataURL,toBlob=canvasProto.toBlob;
  const drawImage=contextProto.drawImage,getImageData=contextProto.getImageData,putImageData=contextProto.putImageData,createElement=Document.prototype.createElement;
  const widthGetter=descriptor(canvasProto,'width').get,heightGetter=descriptor(canvasProto,'height').get;
  const offProto=globalThis.OffscreenCanvas?.prototype,offGetContext=offProto?.getContext,offConvertToBlob=offProto?.convertToBlob;
  const offWidth=offProto&&descriptor(offProto,'width')?.get,offHeight=offProto&&descriptor(offProto,'height')?.get;
  const Bytes=Uint8Array,typedProto=getPrototypeOf(Bytes.prototype);
  const tagGetter=descriptor(typedProto,Symbol.toStringTag).get;
  const bufferGetter=descriptor(typedProto,'buffer').get,byteOffsetGetter=descriptor(typedProto,'byteOffset').get;
  const byteLengthGetter=descriptor(typedProto,'byteLength').get,bufferLengthGetter=descriptor(ArrayBuffer.prototype,'byteLength').get;
  const resizableGetter=descriptor(ArrayBuffer.prototype,'resizable')?.get;
  const imul=Math.imul,ceil=Math.ceil,isInteger=Number.isInteger,isSafeInteger=Number.isSafeInteger;
  const canvases=new WeakMap(),contexts=new WeakMap(),adapters=[];
  let salt=2166136261;
  for(const char of config.seed+'|'+realmOrigin)salt=imul(salt^char.charCodeAt(0),16777619)>>>0;
  function mix(value){value=imul(value^(value>>>16),0x7feb352d);value=imul(value^(value>>>15),0x846ca68b);return (value^(value>>>16))>>>0;}
  function canonical(data,index){
    if(data[index+3]!==255)return;
    const red=data[index]&254,green=data[index+1]&254,blue=data[index+2]&254;
    const bits=mix(salt^(red<<16)^(green<<8)^blue);
    data[index]=red|(bits&1);data[index+1]=green|((bits>>>1)&1);data[index+2]=blue|((bits>>>2)&1);
  }
  function getter(prototype,name){return descriptor(prototype,name)?.get;}
  function wrap(prototype,name,value){
    const previous=descriptor(prototype,name);if(!previous||!previous.configurable)return;
    define(value,'name',{value:name,configurable:true});define(value,'length',{value:previous.value.length,configurable:true});
    define(prototype,name,{...previous,value});
  }
  function parameter(record,name){return apply(record.adapter.getParameter,record.context,[name]);}
  function ordinarySurface(record){
    const {adapter,context}=record;
    if(apply(adapter.isContextLost,context,[]))return false;
    // RED_BITS etc. describe the draw framebuffer. Check both bindings first:
    // querying bits on a mixed-format custom MRT framebuffer can itself error.
    if(parameter(record,0x8ca6)!==null)return false; // FRAMEBUFFER/DRAW_FRAMEBUFFER_BINDING
    if(adapter.webgl2&&(parameter(record,0x8caa)!==null||parameter(record,0x0c02)!==0x0405))return false; // READ_FRAMEBUFFER_BINDING, READ_BUFFER == BACK
    if(!adapter.colorSpace||apply(adapter.colorSpace,context,[])!=='srgb')return false;
    if(adapter.format){const format=apply(adapter.format,context,[]);if(format!==0x8058&&format!==0x8051)return false;} // RGBA8 / RGB8
    if(parameter(record,0x0d52)!==8||parameter(record,0x0d53)!==8||parameter(record,0x0d54)!==8)return false;
    const alpha=parameter(record,0x0d55);return alpha===8||alpha===0;
  }
  function eligible(receiver,adapter,args){
    const record=contexts.get(receiver);if(!record||record.adapter!==adapter||args.length<7)return null;
    // Let WebIDL perform ALL coercive calls itself. In particular, a valueOf
    // hook can change the framebuffer, PACK state or detach the target buffer.
    // These less common calls are passed through without readback protection.
    const [x,y,width,height,format,type,destination]=args;
    if(![x,y,width,height].every(value=>typeof value==='number'&&isInteger(value)&&value>=0&&value<=0x7fffffff)||!width||!height)return null;
    if(format!==0x1908||type!==0x1401)return null; // RGBA / UNSIGNED_BYTE
    let offset=0;
    if(adapter.webgl2&&args.length>=8){offset=args[7];if(typeof offset!=='number'||!isSafeInteger(offset)||offset<0)return null;}
    // Intrinsic accessors neither invoke caller getters/species nor accept
    // proxies. Shared/resizable buffers remain native to avoid concurrent races.
    if(apply(tagGetter,destination,[])!=='Uint8Array')return null;
    const buffer=apply(bufferGetter,destination,[]),byteOffset=apply(byteOffsetGetter,destination,[]),byteLength=apply(byteLengthGetter,destination,[]);
    apply(bufferLengthGetter,buffer,[]); // rejects SharedArrayBuffer
    if(resizableGetter&&apply(resizableGetter,buffer,[]))return null;
    if(!ordinarySurface(record))return null;
    if(x+width>apply(adapter.width,receiver,[])||y+height>apply(adapter.height,receiver,[]))return null;
    if(adapter.webgl2&&(parameter(record,0x88ed)!==null||parameter(record,0x0d02)!==0||parameter(record,0x0d03)!==0||parameter(record,0x0d04)!==0))return null;
    // PIXEL_PACK_BUFFER_BINDING, PACK_ROW_LENGTH, PACK_SKIP_ROWS, PACK_SKIP_PIXELS
    const alignment=parameter(record,0x0d05);if(![1,2,4,8].includes(alignment))return null;
    const rowBytes=width*4,stride=ceil(rowBytes/alignment)*alignment,span=(height-1)*stride+rowBytes;
    if(!isSafeInteger(span)||offset+span>byteLength)return null;
    const target=new Bytes(buffer,byteOffset+offset,span),before=new Bytes(span);
    // Only pixel bytes matter. Padding and everything outside the rectangle
    // must retain the exact values written (or not written) by the native call.
    for(let row=0;row<height;row++)for(let column=0;column<rowBytes;column++)before[row*stride+column]=target[row*stride+column];
    return {record,target,before,height,rowBytes,stride};
  }
  function protect(result){
    if(!result||apply(result.record.adapter.isContextLost,result.record.context,[]))return;
    const {target,before,height,rowBytes,stride}=result;
    let written=false;
    for(let row=0;row<height&&!written;row++)for(let column=0;column<rowBytes;column++)if(target[row*stride+column]!==before[row*stride+column]){written=true;break;}
    // There is no non-destructive API for observing a readPixels GL failure.
    // Never consume getError or modify a target with no observable native write.
    // A successful read into already identical raw bytes is therefore bypassed.
    if(!written)return;
    for(let row=0;row<height;row++)for(let column=0;column<rowBytes;column+=4)canonical(target,row*stride+column);
  }
  for(const [constructor,webgl2] of [[globalThis.WebGLRenderingContext,false],[globalThis.WebGL2RenderingContext,true]]){
    if(!constructor)continue;
    const prototype=constructor.prototype;
    const adapter={prototype,webgl2,readPixels:prototype.readPixels,getParameter:prototype.getParameter,isContextLost:prototype.isContextLost,
      width:getter(prototype,'drawingBufferWidth'),height:getter(prototype,'drawingBufferHeight'),colorSpace:getter(prototype,'drawingBufferColorSpace'),format:getter(prototype,'drawingBufferFormat')};
    if(!adapter.width||!adapter.height)continue;
    adapters.push(adapter);
    wrap(prototype,'readPixels',({readPixels(...args){
      let prepared=null;try{prepared=eligible(this,adapter,args);}catch{} // native validates unusual receivers and views
      const result=apply(adapter.readPixels,this,args);
      // Eligibility never changes GL state. Native exceptions and no-write
      // validation failures preserve the original destination and error queue.
      try{protect(prepared);}catch{}
      return result;
    }}).readPixels);
  }
  if(!adapters.length)return;
  wrap(canvasProto,'getContext',({getContext(...args){
    const result=apply(getContext,this,args);
    for(const adapter of adapters)if(result&&apply(isPrototypeOf,adapter.prototype,[result])){
      const record={context:result,adapter};canvases.set(this,record);contexts.set(result,record);break;
    }
    return result;
  }}).getContext);
  if(offProto)wrap(offProto,'getContext',({getContext(...args){
    const result=apply(offGetContext,this,args);
    for(const adapter of adapters)if(result&&apply(isPrototypeOf,adapter.prototype,[result])){
      const record={context:result,adapter,offscreen:true};canvases.set(this,record);contexts.set(result,record);break;
    }
    return result;
  }}).getContext);
  function snapshot(canvas){
    const record=canvases.get(canvas);if(!record||!ordinarySurface(record))return null;
    const width=apply(record.offscreen?offWidth:widthGetter,canvas,[]),height=apply(record.offscreen?offHeight:heightGetter,canvas,[]);if(!width||!height)return null;
    const clone=apply(createElement,document,['canvas']);clone.width=width;clone.height=height;
    const target=apply(getContext,clone,['2d',{colorSpace:'srgb'}]);
    // drawImage copies the presented default drawing buffer without binding,
    // clearing, reading GL errors, or changing the original GPU/canvas content.
    apply(drawImage,target,[canvas,0,0]);
    const image=apply(getImageData,target,[0,0,width,height]);
    if(image.colorSpace!=='srgb'||image.data.BYTES_PER_ELEMENT!==1)return null;
    for(let index=0;index<image.data.length;index+=4)canonical(image.data,index);
    apply(putImageData,target,[image,0,0]);return clone;
  }
  wrap(canvasProto,'toDataURL',({toDataURL(...args){
    const original=apply(toDataURL,this,args),match=/^data:(image\/[^;,]+);base64,/.exec(original);
    if(!match)return original;
    let clone;try{clone=snapshot(this);}catch{return original;}
    return clone?apply(toDataURL,clone,[match[1],typeof args[1]==='number'?args[1]:undefined]):original;
  }}).toDataURL);
  wrap(canvasProto,'toBlob',({toBlob(...args){
    const callback=args[0];if(typeof callback!=='function')return apply(toBlob,this,args);
    let clone=null,delivered=false;
    const deliver=blob=>{if(delivered)return;delivered=true;apply(callback,undefined,[blob]);};
    const receive=blob=>{
      if(!clone||!blob)return deliver(blob);
      try{apply(toBlob,clone,[deliver,blob.type,typeof args[2]==='number'?args[2]:undefined]);}catch{deliver(blob);}
    };
    const result=apply(toBlob,this,[receive,...args.slice(1)]);
    try{clone=snapshot(this);}catch{}
    return result;
  }}).toBlob);
  if(offProto&&offConvertToBlob)wrap(offProto,'convertToBlob',({convertToBlob(...args){
    const original=apply(offConvertToBlob,this,args);let clone=null;
    try{clone=snapshot(this);}catch{}
    // Preserve native option conversion and rejection. Only lossless PNG is
    // re-encoded; quality-bearing formats and unsupported surfaces stay native.
    return original.then(blob=>clone&&blob.type==='image/png'?new Promise(resolve=>apply(toBlob,clone,[resolve,'image/png'])):blob);
  }}).convertToBlob);
})(__SATLOOT_FINGERPRINT_CONFIG__);
