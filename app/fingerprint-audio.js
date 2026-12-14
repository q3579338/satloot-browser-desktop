// Limited page-layer protection for short, completed offline audio renders.
// This deliberately changes those rendered PCM samples, not AudioBuffer reads.
// Live-array access, realtime graphs, analysers, workers and device data stay native.
((config)=>{
  'use strict';
  const realmOrigin = typeof __satlootFingerprintOrigin === 'undefined' ? (/^https?:$/.test(location.protocol) ? location.origin : null) : __satlootFingerprintOrigin;
  if(!realmOrigin||!globalThis.OfflineAudioContext||!globalThis.OfflineAudioCompletionEvent||!globalThis.AudioBuffer)return;
  if(!/^[a-f0-9]{64}$/.test(config.seed||''))return;
  const apply=Reflect.apply,define=Object.defineProperty,descriptor=Object.getOwnPropertyDescriptor;
  const offlineProto=OfflineAudioContext.prototype,eventProto=OfflineAudioCompletionEvent.prototype,bufferProto=AudioBuffer.prototype;
  const startDescriptor=descriptor(offlineProto,'startRendering'),eventDescriptor=descriptor(eventProto,'renderedBuffer');
  if(!startDescriptor?.configurable||typeof startDescriptor.value!=='function'||!eventDescriptor?.configurable||typeof eventDescriptor.get!=='function')return;
  const startRendering=startDescriptor.value,renderedBuffer=eventDescriptor.get,then=Promise.prototype.then;
  const getChannelData=bufferProto.getChannelData,length=descriptor(bufferProto,'length').get;
  const numberOfChannels=descriptor(bufferProto,'numberOfChannels').get,sampleRate=descriptor(bufferProto,'sampleRate').get;
  const Uint32=Uint32Array,seen=new WeakSet(),has=WeakSet.prototype.has,add=WeakSet.prototype.add,imul=Math.imul;
  let salt=2166136261;
  for(const char of config.seed+'|'+realmOrigin+'|offline-audio-v1')salt=imul(salt^char.charCodeAt(0),16777619)>>>0;
  function mix(value){value=imul(value^(value>>>16),0x7feb352d);value=imul(value^(value>>>15),0x846ca68b);return (value^(value>>>16))>>>0;}
  function protect(buffer){
    if(apply(has,seen,[buffer]))return buffer;
    const channels=apply(numberOfChannels,buffer,[]),frames=apply(length,buffer,[]),rate=apply(sampleRate,buffer,[]);
    apply(add,seen,[buffer]);
    // At most 1 MiB of PCM, stereo and six seconds. Longer renders and larger
    // channel layouts are outside this deliberately narrow protection scope.
    if(channels<1||channels>2||frames*channels>262144||frames/rate>6)return buffer;
    const views=[];
    // Acquire all native live arrays before mutating any channel. Do not wrap
    // getChannelData/copyFromChannel/copyToChannel or substitute copied arrays.
    for(let channel=0;channel<channels;channel++){
      const samples=apply(getChannelData,buffer,[channel]);
      views.push(new Uint32(samples.buffer,samples.byteOffset,samples.length));
    }
    for(const words of views)for(let i=0;i<words.length;i++){
      const original=words[i],exponent=original&0x7f800000;
      // Preserve signed zero, subnormals, infinities and every NaN payload.
      if(exponent===0||exponent===0x7f800000)continue;
      const canonical=original&0xfffffffc;
      // Canonical low bits are stable and idempotent, never additive noise.
      // Sign/exponent stay intact; the maximum change is three Float32 ULPs.
      words[i]=(canonical|(mix(salt^canonical)&3))>>>0;
    }
    return buffer;
  }
  function safelyProtect(buffer){try{return protect(buffer);}catch{return buffer;}}
  const wrappedStart=({startRendering(...args){
    // Native validation/coercion runs once. A rejected native Promise retains
    // its rejection reason; the returned chain does not swallow that failure.
    return apply(then,apply(startRendering,this,args),[safelyProtect]);
  }}).startRendering;
  define(wrappedStart,'length',{value:startRendering.length,configurable:true});
  const wrappedEvent=descriptor({get renderedBuffer(){
    const buffer=apply(renderedBuffer,this,[]);
    // Synthetic events can carry arbitrary ordinary AudioBuffers. Leave those
    // untouched; only a browser-generated completion is an offline result.
    return this.isTrusted?safelyProtect(buffer):buffer;
  }},'renderedBuffer').get;
  define(offlineProto,'startRendering',{...startDescriptor,value:wrappedStart});
  define(eventProto,'renderedBuffer',{...eventDescriptor,get:wrappedEvent});
})(__SATLOOT_FINGERPRINT_CONFIG__);
