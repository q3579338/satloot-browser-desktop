using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Diagnostics;using System.Runtime.InteropServices;using System.Text.RegularExpressions;using System.Threading;using System.Web.Script.Serialization;using System.Windows.Automation;

// Browser-owned accessibility controls only. Never reads ValuePattern, text
// ranges, password databases, documents, clipboard or desktop-wide inputs.
class PasswordSuggestions {
 class Request {public long container,parent,expiresAt;public string chromePath,hostPath,account,accountKind,origin,path;public bool select;}
 delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc cb,IntPtr p);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]static extern IntPtr GetParent(IntPtr h);
 [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr h,uint flag);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr GetProp(IntPtr h,string key);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")]static extern IntPtr GetWindowLongPtr(IntPtr h,int index);
 static bool SamePath(int pid,string file){try{using(var p=Process.GetProcessById(pid))return String.Equals(Path.GetFullPath(p.MainModule.FileName),Path.GetFullPath(file),StringComparison.OrdinalIgnoreCase);}catch{return false;}}
 static bool Owner(IntPtr h,IntPtr root){for(int i=0;i<20&&h!=IntPtr.Zero;i++,h=GetWindow(h,4))if(h==root)return true;return false;}
 static bool ChromeWindow(IntPtr h){var b=new StringBuilder(128);GetClassName(h,b,128);return b.ToString().StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal);}
 static string ClassName(IntPtr h){var b=new StringBuilder(128);GetClassName(h,b,128);return b.ToString();}
 internal static bool ActivationOwnerMatches(IntPtr primary,IntPtr container,uint browserPid){
  var owner=GetProp(container,"SATLOOT.Native.ActivationOwner");uint pid;
  if(owner==IntPtr.Zero||GetWindowThreadProcessId(owner,out pid)==0||pid!=browserPid||IsWindowVisible(owner)||ClassName(owner)!="SATLOOT.Native.ActivationOwner")return false;
  long style=GetWindowLongPtr(owner,-16).ToInt64(),extended=GetWindowLongPtr(owner,-20).ToInt64();
  return (style&0x40000000L)==0&&(extended&0x08000080L)==0x08000080L&&GetWindow(owner,4)==IntPtr.Zero&&GetProp(owner,"SATLOOT.Native.OwnerAnchor")==container&&GetWindow(primary,4)==owner;
 }
 internal static bool LegacyOwnerMatches(IntPtr primary,IntPtr container,IntPtr parent){
  // The old primary was directly owned by the authenticated manager. Never
  // treat an arbitrary hidden/intermediate owner chain as this legacy model.
  return GetProp(container,"SATLOOT.Native.ActivationOwner")==IntPtr.Zero&&GetWindow(primary,4)==parent&&GetProp(parent,"SATLOOT.Native.OwnerAnchor")==IntPtr.Zero;
 }
 sealed class NativeScope {internal IntPtr container,parent,primary,activationOwner;internal uint pid;internal string model;}
 static string Scope(Request q,out NativeScope scope){
  scope=null;if(q==null||q.container<=0||q.parent<=0)return "native_request";
  bool email=q.accountKind=="email";
  if(email?(!EmailAccount(q.account)||q.origin!="https://flow-merchant.testnet3.goat.network"||q.path!="/login"):(!String.IsNullOrEmpty(q.accountKind)||!Regex.IsMatch(q.account??"",@"^0x[a-fA-F0-9]{40}$")))return "native_site_identity";
  if(q.expiresAt<Millis()||q.expiresAt>Millis()+5000)return "native_request_expired";
  var container=new IntPtr(q.container);var parent=new IntPtr(q.parent);uint hostPid,parentPid;
  if(GetWindowThreadProcessId(container,out hostPid)==0||GetWindowThreadProcessId(parent,out parentPid)==0||GetParent(container)!=parent||GetProp(container,"SATLOOT.Native.Container")!=new IntPtr(1))return "native_container_parent";
  if(!SamePath((int)hostPid,q.hostPath))return "native_host_identity";
  string manager;try{manager=Process.GetProcessById((int)parentPid).ProcessName;}catch{return "native_manager_identity";}if(manager!="SATLOOT Browser"&&manager!="electron")return "native_manager_identity";
  uint pid=(uint)GetProp(container,"SATLOOT.Native.BrowserPid").ToInt64();var primary=GetProp(container,"SATLOOT.Native.Primary");uint primaryPid;
  if(pid==0||GetWindowThreadProcessId(primary,out primaryPid)==0||pid!=primaryPid||!SamePath((int)pid,q.chromePath))return "native_browser_identity";
  if(GetProp(primary,"SATLOOT.Native.Main")==IntPtr.Zero||!ChromeWindow(primary)||(GetWindowLongPtr(primary,-16).ToInt64()&0x40000000L)!=0)return "native_primary_identity";
  var activationOwner=GetProp(container,"SATLOOT.Native.ActivationOwner");
  bool anchored=activationOwner!=IntPtr.Zero;
  if(anchored?!ActivationOwnerMatches(primary,container,pid):!LegacyOwnerMatches(primary,container,parent))return "native_owner_binding";
  scope=new NativeScope{container=container,parent=parent,primary=primary,activationOwner=activationOwner,pid=pid,model=anchored?"activation-owner":"legacy-direct-owner"};return null;
 }
 static object ScopeFailure(string stage){return new{ok=false,code=stage=="native_request_expired"?"NATIVE_REQUEST_EXPIRED":"NATIVE_SCOPE",scopeStage=stage,scopeVerified=false};}
 internal static bool AccountMatch(string text,string account){if(String.IsNullOrEmpty(text)||!Regex.IsMatch(account??"",@"^0x[a-fA-F0-9]{40}$"))return false;foreach(Match m in Regex.Matches(text,@"0x[a-fA-F0-9]{12,40}(?![a-fA-F0-9])")){string v=m.Value;if(v.Length==42&&String.Equals(v,account,StringComparison.OrdinalIgnoreCase))return true;if(v.Length>=16&&v.Length<42&&account.StartsWith(v,StringComparison.OrdinalIgnoreCase)&&Regex.IsMatch(text.Substring(m.Index+m.Length),@"^\s*(?:\.\.\.|…|\u2026)"))return true;}return false;}
 internal static bool EmailAccount(string account){return account!=null&&account.Length<=320&&Regex.IsMatch(account,@"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$");}
 internal static bool EmailMatch(string text,string account){
  if(String.IsNullOrEmpty(text)||!EmailAccount(account))return false;
  // Complete, case-sensitive identity only. Never accept a truncated username,
  // another address containing it, or an ID embedded in a URL/other token.
  return Regex.IsMatch(text,@"(?<![\p{L}\p{N}.!#$%&'*+/=?^_`{|}~@:/-])"+Regex.Escape(account)+@"(?![\p{L}\p{N}.!#$%&'*+/=?^_`{|}~@:/-])");
 }
 static bool PasswordContext(AutomationElement e,AutomationElement root){for(int n=0;n<7&&e!=null;n++){var c=e.Current;if(c.ControlType==ControlType.Document)return false;if(Regex.IsMatch(c.Name??"",@"password|密码|密碼|[•●]{3}",RegexOptions.IgnoreCase))return true;if(e.Equals(root))break;e=TreeWalker.ControlViewWalker.GetParent(e);}return false;}
 static long Millis(){return (long)(DateTime.UtcNow-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds;}
 internal static int[] LeafIndices(int[] parents){var result=new List<int>();for(int i=0;i<parents.Length;i++){bool ancestor=false;for(int j=0;j<parents.Length;j++)if(parents[j]==i){ancestor=true;break;}if(!ancestor)result.Add(i);}return result.ToArray();}
 internal static int[] AcceptanceRowIndices(int[] parents){int[] leaves=LeafIndices(parents);var result=new List<int>();foreach(int leaf in leaves){int row=leaf;for(int hop=0;hop<parents.Length;hop++){int parent=parents[row];if(parent<0)break;int count=0;foreach(int other in leaves){int p=other;for(int n=0;n<parents.Length&&p>=0;n++,p=parents[p])if(p==parent){count++;break;}}if(count!=1)break;row=parent;}result.Add(row);}return result.ToArray();}
 static List<AutomationElement> LogicalRows(List<AutomationElement> rows){var parents=new int[rows.Count];for(int i=0;i<rows.Count;i++){parents[i]=-1;var p=TreeWalker.ControlViewWalker.GetParent(rows[i]);for(int depth=0;depth<30&&p!=null;depth++,p=TreeWalker.ControlViewWalker.GetParent(p)){bool found=false;for(int j=0;j<rows.Count;j++)if(i!=j&&Automation.Compare(p,rows[j])){parents[i]=j;found=true;break;}if(found)break;}}var result=new List<AutomationElement>();foreach(int index in AcceptanceRowIndices(parents))result.Add(rows[index]);return result;}
 static bool InDocument(AutomationElement e,AutomationElement root){for(int n=0;n<30&&e!=null;n++){if(e.Current.ControlType==ControlType.Document)return true;if(e.Equals(root))return false;e=TreeWalker.ControlViewWalker.GetParent(e);}return true;}
 static object Run(Request q){
  NativeScope scope;string stage=Scope(q,out scope);if(stage!=null)return ScopeFailure(stage);
  var json=new JavaScriptSerializer();var response=json.Deserialize<Dictionary<string,object>>(json.Serialize(Suggestions(q,scope)));if(!response.ContainsKey("scopeStage")){response["scopeStage"]="native_suggestions";response["scopeVerified"]=true;response["ownerModel"]=scope.model;}return response;
 }
 static object Suggestions(Request q,NativeScope scope){
  bool email=q.accountKind=="email";
  var container=scope.container;var parent=scope.parent;var primary=scope.primary;uint pid=scope.pid;
  var roots=new List<IntPtr>();if(IsWindowVisible(primary))roots.Add(primary);EnumWindows(delegate(IntPtr h,IntPtr unused){uint actual;GetWindowThreadProcessId(h,out actual);if(h!=primary&&actual==pid&&IsWindowVisible(h)&&ChromeWindow(h)&&(Owner(h,primary)||Owner(h,parent)))roots.Add(h);return true;},IntPtr.Zero);
  bool popup=false,verification=false;int candidates=0;var matches=new List<AutomationElement>();
  var roles=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.MenuItem),new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ListItem),new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button));
  foreach(var hwnd in roots){if(hwnd!=primary)popup=true;var root=AutomationElement.FromHandle(hwnd);var rows=root.FindAll(TreeScope.Descendants,roles);for(int i=0;i<Math.Min(500,rows.Count);i++){var row=rows[i];try{var c=row.Current;if(c.ProcessId!=(int)pid||c.IsOffscreen||!c.IsEnabled||InDocument(row,root))continue;string name=c.Name??"";if(hwnd!=primary&&Regex.IsMatch(name,@"verify.*(?:you|identity)|身份验证|身分驗證|Windows Hello",RegexOptions.IgnoreCase))verification=true;if(!PasswordContext(row,root))continue;candidates++;if((email?EmailMatch(name,q.account):AccountMatch(name,q.account))&&!matches.Exists(x=>Automation.Compare(x,row)))matches.Add(row);}catch(ElementNotAvailableException){}}}
  // Chrome exposes a suggestion row and its content cell as nested ListItems.
  // Collapse only ancestor/descendant representations; sibling rows stay
  // ambiguous. Invoke the actual row: the content cell's enter/exit event
  // handler consumes the accessible default click without accepting a fill.
  matches=LogicalRows(matches);
  if(verification)return new{ok=true,nativePopupVisible=popup,matchingSuggestion=matches.Count>0,matchingCount=matches.Count,requiresUserVerification=(bool?)true,selected=false,code="VERIFICATION_REQUIRED"};
  if(matches.Count!=1)return new{ok=true,nativePopupVisible=popup,matchingSuggestion=matches.Count>0,matchingCount=matches.Count,requiresUserVerification=(bool?)null,selected=false,code=matches.Count>1?"AMBIGUOUS_SUGGESTIONS":candidates>0?"NO_MATCHING_SUGGESTION":"NO_EXPOSED_NATIVE_SUGGESTION"};
  object pattern;if(!matches[0].TryGetCurrentPattern(InvokePattern.Pattern,out pattern))return new{ok=true,nativePopupVisible=popup,matchingSuggestion=true,matchingCount=1,requiresUserVerification=(bool?)null,selected=false,code="NATIVE_INVOKE_UNAVAILABLE"};
  NativeScope fresh;string failure=Scope(q,out fresh);if(failure!=null)return ScopeFailure(failure);if(fresh.primary!=scope.primary||fresh.pid!=scope.pid||fresh.activationOwner!=scope.activationOwner||fresh.model!=scope.model)return ScopeFailure("native_scope_changed");if(q.select)((InvokePattern)pattern).Invoke();return new{ok=true,nativePopupVisible=popup,matchingSuggestion=true,matchingCount=1,requiresUserVerification=(bool?)null,invoked=q.select,selected=q.select?(bool?)null:false,code=q.select?"SUGGESTION_INVOKED":"MATCH_FOUND"};
 }
 [MTAThread]static int Main(){try{string input=Console.In.ReadToEnd();if(input.Length>8192)throw new Exception();var json=new JavaScriptSerializer();Console.Out.Write(json.Serialize(Run(json.Deserialize<Request>(input))));return 0;}catch{Console.Out.Write("{\"ok\":false,\"code\":\"NATIVE_ACCESS_UNAVAILABLE\",\"scopeStage\":\"native_access\",\"scopeVerified\":false}");return 1;}}
}
