// Prototype helper: physical monitor metadata and pixel-exact overlay placement.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ScopesDesktop {
    const int SWP_NOSIZE=0x0001,SWP_NOMOVE=0x0002,SWP_NOACTIVATE=0x0010;
    static readonly IntPtr HWND_TOPMOST=new IntPtr(-1),HWND_NOTOPMOST=new IntPtr(-2);
    const long WS_EX_TOPMOST=0x00000008L;
    const long WS_EX_TOOLWINDOW=0x00000080L,WS_EX_APPWINDOW=0x00040000L,WS_EX_NOACTIVATE=0x08000000L;
    const int GWL_EXSTYLE=-20,DWMWA_CLOAKED=14;
    const uint GW_OWNER=4,GW_ENABLEDPOPUP=6,GA_ROOTOWNER=3;
    const uint WDA_NONE=0x00000000,WDA_EXCLUDEFROMCAPTURE=0x00000011;
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct MonitorInfo {
        public int size;public Rect monitor,work;public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string device;
    }
    public class Monitor { public int x,y,width,height;public string device; }
    delegate bool MonitorCallback(IntPtr monitor,IntPtr dc,ref Rect rect,IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc,IntPtr rect,MonitorCallback callback,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetWindowRect(IntPtr window,out Rect rect);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetClientRect(IntPtr window,out Rect rect);
    [DllImport("user32.dll",SetLastError=true)] static extern bool ClientToScreen(IntPtr window,ref Point point);
    [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW",SetLastError=true)] static extern IntPtr GetWindowLongPtr(IntPtr window,int index);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint command);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window,uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window,int attribute,out int value,int size);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetWindowDisplayAffinity(IntPtr window,out uint affinity);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window,IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc,ref BitmapInfo info,uint usage,out IntPtr bits,IntPtr section,uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr destination,int x,int y,int width,int height,IntPtr source,int sourceX,int sourceY,uint operation);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
    [StructLayout(LayoutKind.Sequential)] struct BitmapInfoHeader {
        public uint size; public int width,height; public ushort planes,bitsPerPixel; public uint compression,sizeImage;
        public int xPixelsPerMeter,yPixelsPerMeter; public uint colorsUsed,important;
    }
    [StructLayout(LayoutKind.Sequential)] struct BitmapInfo { public BitmapInfoHeader header; public uint color0,color1,color2,color3; }
    public class CaptureResult { public byte[] bytes; public Monitor[] monitors; public long captureMs; }
    public static Monitor[] Monitors(){
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{
            var result=new List<Monitor>();
            MonitorCallback callback=delegate(IntPtr monitor,IntPtr dc,ref Rect r,IntPtr data){
                var info=new MonitorInfo{size=Marshal.SizeOf(typeof(MonitorInfo))};
                if(!GetMonitorInfo(monitor,ref info))return false;
                result.Add(new Monitor{x=r.left,y=r.top,width=r.right-r.left,height=r.bottom-r.top,device=info.device});return true;
            };
            if(!EnumDisplayMonitors(IntPtr.Zero,IntPtr.Zero,callback,IntPtr.Zero))throw new Exception("Cannot enumerate physical monitors");
            return result.ToArray();
        }finally{if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);}
    }
    public static void PositionWindow(long handle,int x,int y,int width,int height){
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{if(!SetWindowPos(new IntPtr(handle),IntPtr.Zero,x,y,width,height,0x0014))throw new Exception("Cannot place selection overlay");}
        finally{if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);}
    }
    static object WindowGeometry(IntPtr window){
        if(window==IntPtr.Zero||!IsWindow(window))throw new Exception("Invalid window handle");
        Rect outer,client;var origin=new Point();
        if(!GetWindowRect(window,out outer)||!GetClientRect(window,out client)||!ClientToScreen(window,ref origin))throw new Win32Exception(Marshal.GetLastWin32Error(),"Cannot query window geometry");
        return new {clientOrigin=new {x=origin.x,y=origin.y},client=new {width=client.right-client.left,height=client.bottom-client.top},outer=new {x=outer.left,y=outer.top,width=outer.right-outer.left,height=outer.bottom-outer.top}};
    }
    public static object QueryWindowGeometry(long handle){
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{return WindowGeometry(new IntPtr(handle));}
        finally{if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);}
    }
    // Client origins and native rectangles are physical desktop pixels. NOSIZE
    // avoids Electron's fractional-DPI getBounds/setBounds size rounding.
    public static object MoveWindowClient(long handle,int x,int y){
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        try{
            var window=new IntPtr(handle);if(window==IntPtr.Zero||!IsWindow(window))throw new Exception("Invalid window handle");
            Rect outer;var origin=new Point();
            if(!GetWindowRect(window,out outer)||!ClientToScreen(window,ref origin))throw new Win32Exception(Marshal.GetLastWin32Error(),"Cannot query window origin");
            int left=checked(x+outer.left-origin.x),top=checked(y+outer.top-origin.y);
            if(!SetWindowPos(window,IntPtr.Zero,left,top,0,0,0x0015))throw new Win32Exception(Marshal.GetLastWin32Error(),"Cannot move window");
            return WindowGeometry(window);
        }finally{if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);}
    }
    public static object SetTopmost(long handle,bool topmost){
        var window=new IntPtr(handle);
        if(window==IntPtr.Zero||!IsWindow(window))throw new Exception("Invalid window handle");
        var after=topmost?HWND_TOPMOST:HWND_NOTOPMOST;
        var flags=(uint)(SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);
        if(!SetWindowPos(window,after,0,0,0,0,flags))throw new Win32Exception(Marshal.GetLastWin32Error(),"Cannot set window z-order");
        var exStyle=GetWindowLongPtr(window,-20).ToInt64();
        var actual=(exStyle&WS_EX_TOPMOST)!=0;
        if(actual!=topmost)throw new Exception(string.Format("Window z-order verification failed: expected topmost={0}, actual={1}",topmost,actual));
        return new { topmost=actual, noActivate=true };
    }
    public static object QueryWindowState(long handle){
        var window=new IntPtr(handle);
        if(window==IntPtr.Zero||!IsWindow(window))throw new Exception("Invalid window handle");
        var exStyle=GetWindowLongPtr(window,GWL_EXSTYLE).ToInt64();
        int cloaked=0;
        var cloakResult=DwmGetWindowAttribute(window,DWMWA_CLOAKED,out cloaked,sizeof(int));
        Func<IntPtr,long> asHandle=value=>value==IntPtr.Zero?0:value.ToInt64();
        return new {
            handle=handle,
            enabled=IsWindowEnabled(window),visible=IsWindowVisible(window),iconic=IsIconic(window),
            topmost=(exStyle&WS_EX_TOPMOST)!=0,noActivate=(exStyle&WS_EX_NOACTIVATE)!=0,
            toolWindow=(exStyle&WS_EX_TOOLWINDOW)!=0,appWindow=(exStyle&WS_EX_APPWINDOW)!=0,
            owner=asHandle(GetWindow(window,GW_OWNER)),rootOwner=asHandle(GetAncestor(window,GA_ROOTOWNER)),
            enabledPopup=asHandle(GetWindow(window,GW_ENABLEDPOPUP)),lastActivePopup=asHandle(GetLastActivePopup(window)),
            cloaked=cloakResult==0?(bool?)(cloaked!=0):null,dwmHresult=cloakResult
        };
    }
    public static object VerifyDisplayAffinity(long handle,bool excludeFromCapture){
        var window=new IntPtr(handle);
        if(window==IntPtr.Zero||!IsWindow(window))throw new Exception("Invalid window handle");
        uint actual;
        if(!GetWindowDisplayAffinity(window,out actual))throw new Win32Exception(Marshal.GetLastWin32Error(),"Cannot query window display affinity");
        var excluded=actual==WDA_EXCLUDEFROMCAPTURE;
        return new { requested=excludeFromCapture, verified=excluded==excludeFromCapture, affinity=actual, verifiedBehindContent=false };
    }
    public static CaptureResult Capture(int x,int y,int width,int height){
        if(width<1||height<1)throw new Exception("Invalid capture size");
        IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
        var stopwatch=Stopwatch.StartNew();
        IntPtr screen=IntPtr.Zero, memory=IntPtr.Zero, bitmap=IntPtr.Zero, old=IntPtr.Zero, bits=IntPtr.Zero;
        try{
            screen=GetDC(IntPtr.Zero);if(screen==IntPtr.Zero)throw new Exception("Cannot acquire desktop DC");
            memory=CreateCompatibleDC(screen);if(memory==IntPtr.Zero)throw new Exception("Cannot create capture DC");
            var info=new BitmapInfo{header=new BitmapInfoHeader{size=(uint)Marshal.SizeOf(typeof(BitmapInfoHeader)),width=width,height=-height,planes=1,bitsPerPixel=32,compression=0}};
            bitmap=CreateDIBSection(screen,ref info,0,out bits,IntPtr.Zero,0);if(bitmap==IntPtr.Zero||bits==IntPtr.Zero)throw new Exception("Cannot create capture bitmap");
            old=SelectObject(memory,bitmap);if(old==IntPtr.Zero)throw new Exception("Cannot select capture bitmap");
            if(!BitBlt(memory,0,0,width,height,screen,x,y,0x00CC0020|0x40000000)||!GdiFlush())throw new Exception("Cannot copy desktop pixels");
            var bytes=new byte[checked(width*height*4)];Marshal.Copy(bits,bytes,0,bytes.Length);
            for(int i=3;i<bytes.Length;i+=4)bytes[i]=255;
            return new CaptureResult{bytes=bytes,monitors=null,captureMs=stopwatch.ElapsedMilliseconds};
        }finally{
            if(old!=IntPtr.Zero&&memory!=IntPtr.Zero)SelectObject(memory,old);
            if(bitmap!=IntPtr.Zero)DeleteObject(bitmap);
            if(memory!=IntPtr.Zero)DeleteDC(memory);
            if(screen!=IntPtr.Zero)ReleaseDC(IntPtr.Zero,screen);
            if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);
        }
    }
}
