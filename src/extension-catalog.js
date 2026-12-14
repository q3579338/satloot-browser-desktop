// Keep removed package history out of the installed-extension list. An explicit
// pending installation is still visible; disabled extensions remain installed.
export function visibleManagedExtensions(extensions=[]){
 return extensions.filter(extension=>extension.storage!=='chrome-native'&&!extension.internalFingerprint&&(extension.installed!==false||extension.stateRequest?.install===true));
}
export function visibleNativeExtensions(extensions=[]){
 return extensions.filter(extension=>!(extension.available===false&&extension.reason==='package-missing'));
}
