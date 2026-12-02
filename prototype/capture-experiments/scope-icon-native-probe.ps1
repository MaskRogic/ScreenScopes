param([long]$WindowHandle,[int]$TargetX,[int]$TargetY,[switch]$Persistent)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ScopeMoveProbe {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left,top,right,bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll",SetLastError=true)] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll",SetLastError=true)] static extern bool GetWindowRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll",SetLastError=true)] static extern bool GetClientRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll",SetLastError=true)] static extern bool ClientToScreen(IntPtr window,ref Point point);
 static object Geometry(IntPtr window) {Rect outer,client;Point origin=new Point();if(!GetWindowRect(window,out outer)||!GetClientRect(window,out client)||!ClientToScreen(window,ref origin))throw new Win32Exception();return new {outer=outer,client=client,clientOrigin=origin};}
 public static object Query(long handle){IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));try{return Geometry(new IntPtr(handle));}finally{if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);}}
 public static object MoveClient(long handle,int x,int y){IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));try{var window=new IntPtr(handle);Rect outer;Point origin=new Point();if(!GetWindowRect(window,out outer)||!ClientToScreen(window,ref origin))throw new Win32Exception();if(!SetWindowPos(window,IntPtr.Zero,x+outer.left-origin.x,y+outer.top-origin.y,0,0,0x15))throw new Win32Exception();return Geometry(window);}finally{if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);}}
 public static object Move(long handle,int x,int y) {
  IntPtr old=SetThreadDpiAwarenessContext(new IntPtr(-4));try{var window=new IntPtr(handle);var before=Geometry(window);if(!SetWindowPos(window,IntPtr.Zero,x,y,0,0,0x15))throw new Win32Exception();return new{before=before,after=Geometry(window)};}finally{if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);}
 }
}
'@
if($Persistent){
 while($null -ne ($line=[Console]::ReadLine())){
  try{$request=$line|ConvertFrom-Json;$result=if($request.command -eq 'moveClient'){[ScopeMoveProbe]::MoveClient([long]$request.handle,[int]$request.x,[int]$request.y)}else{[ScopeMoveProbe]::Query([long]$request.handle)};[Console]::WriteLine((@{id=$request.id;result=$result}|ConvertTo-Json -Depth 7 -Compress))}
  catch{[Console]::WriteLine((@{id=$request.id;error=$_.Exception.Message}|ConvertTo-Json -Compress))}
 }
}else{[ScopeMoveProbe]::Move($WindowHandle,$TargetX,$TargetY)|ConvertTo-Json -Depth 6 -Compress}
