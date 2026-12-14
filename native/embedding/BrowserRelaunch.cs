using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// Track Windows process membership for one browser environment. The job has
// no termination, resource or UI limits. Only a direct same-profile browser
// successor is eligible, never a renderer or another Chrome installation.
internal sealed class BrowserRelaunch : IDisposable {
    const int Capacity = 2048, BufferSize = 8 + Capacity * 8;
    readonly string executable, profile;
    readonly IntPtr job, processList;
    readonly HashSet<uint> otherProcesses = new HashSet<uint>();

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr buffer,int capacity,IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool member);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process,int flags,StringBuilder path,ref int size);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process,int kind,IntPtr buffer,int length,out int returned);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command,out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);

    internal BrowserRelaunch(string executable,string profile) {
        this.executable=executable;this.profile=profile;
        job=CreateJobObject(IntPtr.Zero,null);
        if(job==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error(),"Browser process tracking could not start");
        processList=Marshal.AllocHGlobal(BufferSize);
    }
    internal void Track(IntPtr process) {
        if(!AssignProcessToJobObject(job,process))throw new Win32Exception(Marshal.GetLastWin32Error(),"Could not track the browser environment process");
    }
    internal bool TryFind(uint previousPid,out NativeMethods.ProcessInfo successor) {
        successor=new NativeMethods.ProcessInfo();
        if(!QueryInformationJobObject(job,3,processList,BufferSize,IntPtr.Zero))return false;
        int count=Marshal.ReadInt32(processList,4);
        if(count<1||count>Capacity)return false;
        var present=new HashSet<uint>();
        for(int i=0;i<count;i++)present.Add((uint)Marshal.ReadIntPtr(processList,8+i*IntPtr.Size).ToInt64());
        otherProcesses.IntersectWith(present);
        foreach(uint pid in present) {
            if(pid==previousPid||otherProcesses.Contains(pid))continue;
            var process=OpenProcess(0x00101000,false,pid); // Query limited information + synchronize.
            if(process==IntPtr.Zero)continue;
            try {
                bool member;
                if(!IsProcessInJob(process,job,out member)||!member||NativeMethods.WaitForSingleObject(process,0)!=258)continue;
                bool matches;
                if(!TryMatch(process,previousPid,out matches))continue;
                if(!matches){otherProcesses.Add(pid);continue;}
                uint thread=FirstThread(pid);
                if(thread==0)continue;
                successor=new NativeMethods.ProcessInfo{pid=pid,tid=thread,process=process};
                process=IntPtr.Zero;
                return true;
            } finally {if(process!=IntPtr.Zero)NativeMethods.CloseHandle(process);}
        }
        return false;
    }
    bool TryMatch(IntPtr process,uint previousPid,out bool matches) {
        matches=false;
        var image=new StringBuilder(32768);int length=image.Capacity;
        if(!QueryFullProcessImageName(process,0,image,ref length))return false;
        if(!String.Equals(executable,image.ToString(),StringComparison.OrdinalIgnoreCase))return true;
        // ProcessBasicInformation ends with the inherited parent process ID.
        int basicSize=6*IntPtr.Size,returned;
        var buffer=Marshal.AllocHGlobal(basicSize);
        try {
            if(NtQueryInformationProcess(process,0,buffer,basicSize,out returned)!=0)return false;
            if(Marshal.ReadIntPtr(buffer,5*IntPtr.Size).ToInt64()!=previousPid)return true;
        } finally {Marshal.FreeHGlobal(buffer);}
        // ProcessCommandLineInformation returns a local UNICODE_STRING. Only
        // inspect our job members with matching image and immediate parent.
        const int commandInfo=60;
        NtQueryInformationProcess(process,commandInfo,IntPtr.Zero,0,out returned);
        if(returned<16||returned>131072)return false;
        buffer=Marshal.AllocHGlobal(returned);
        try {
            int actual;
            if(NtQueryInformationProcess(process,commandInfo,buffer,returned,out actual)!=0)return false;
            int bytes=(ushort)Marshal.ReadInt16(buffer),pointerOffset=IntPtr.Size;
            IntPtr text=Marshal.ReadIntPtr(buffer,pointerOffset);
            long offset=text.ToInt64()-buffer.ToInt64();
            if(offset<16||offset+bytes>returned||bytes%2!=0)return false;
            matches=MatchesProfile(Marshal.PtrToStringUni(text,bytes/2));
            return true;
        } finally {Marshal.FreeHGlobal(buffer);}
    }
    bool MatchesProfile(string command) {
        int count;
        var argv=CommandLineToArgvW(command,out count);
        if(argv==IntPtr.Zero)return false;
        try {
            bool matched=false,restart=false;
            const string profileSwitch="--user-data-dir=";
            for(int i=1;i<count;i++) {
                string arg=Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv,i*IntPtr.Size));
                if(arg=="--")break;
                if(arg=="--type"||arg.StartsWith("--type=",StringComparison.Ordinal))return false;
                if(arg=="--restart"||arg=="--no-startup-window")restart=true;
                if(!arg.StartsWith(profileSwitch,StringComparison.Ordinal))continue;
                if(matched||!String.Equals(arg.Substring(profileSwitch.Length),profile,StringComparison.OrdinalIgnoreCase))return false;
                matched=true;
            }
            return matched&&restart;
        } finally {LocalFree(argv);}
    }
    static uint FirstThread(uint pid) {
        uint result=0;DateTime oldest=DateTime.MaxValue;
        try {
            using(var process=Process.GetProcessById((int)pid)) {
                foreach(ProcessThread thread in process.Threads)using(thread) {
                    DateTime started;
                    try{started=thread.StartTime;}catch(Win32Exception){continue;}catch(InvalidOperationException){continue;}
                    if(started<oldest){oldest=started;result=(uint)thread.Id;}
                }
            }
        }catch(ArgumentException){}catch(InvalidOperationException){}catch(Win32Exception){}
        return result;
    }
    public void Dispose() {Marshal.FreeHGlobal(processList);NativeMethods.CloseHandle(job);}
}
