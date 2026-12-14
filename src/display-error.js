export function displayError(error){
 return String(error?.message||error||'操作未完成，请重试').replace(/^Error invoking remote method ['"]satloot:manager['"]:\s*(?:Error:\s*)?/,'');
}
