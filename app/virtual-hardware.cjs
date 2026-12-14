'use strict';
const crypto=require('node:crypto');
const catalog=require('./virtual-hardware-catalog.json');
const GPU_IDS=new Set(catalog.gpus.map(row=>row.id));
const MEMORY=new Set([2,4,8,16,32]);
function virtualHardwareSettings(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['version','gpuId','cpuThreads','memoryGiB'].includes(key))||value.version!==1||!GPU_IDS.has(value.gpuId)||!Number.isInteger(value.cpuThreads)||value.cpuThreads<1||value.cpuThreads>128||!MEMORY.has(value.memoryGiB))throw Error('虚拟硬件配置不正确，请重新生成或选择支持的参数');
 return {version:1,gpuId:value.gpuId,cpuThreads:value.cpuThreads,memoryGiB:value.memoryGiB};
}
function generateVirtualFingerprint(input={}){
 const previous=input.native?.virtualHardware;
 const options=catalog.presets.filter(row=>!previous||row.gpuId!==previous.gpuId||row.cpuThreads!==previous.cpuThreads||row.memoryGiB!==previous.memoryGiB||row.screen.width!==input.native?.screen?.width||row.screen.height!==input.native?.screen?.height);
 const preset=options[crypto.randomInt(options.length)];
 return {...input,version:4,mode:'kernel',seed:crypto.randomBytes(32).toString('hex'),exceptions:input.exceptions??[],native:{...input.native,cpuCap:preset.cpuThreads,memoryCapGiB:preset.memoryGiB,gpuIdentity:true,fontPack:input.native?.fontPack===null?null:'noto-basic-v1',screen:{...preset.screen},virtualHardware:{version:1,gpuId:preset.gpuId,cpuThreads:preset.cpuThreads,memoryGiB:preset.memoryGiB}}};
}
module.exports={virtualHardwareSettings,generateVirtualFingerprint,catalog};
