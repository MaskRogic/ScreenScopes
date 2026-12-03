#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <fcntl.h>
#include <io.h>
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>
#include <chrono>
#include <iomanip>
#include <limits>
#include <cwchar>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "user32.lib")

using Microsoft::WRL::ComPtr;
struct Output { std::wstring name; RECT desktop{}; std::string binding; ComPtr<IDXGIOutputDuplication> dup; ComPtr<ID3D11Device> dev; ComPtr<ID3D11DeviceContext> ctx; ComPtr<ID3D11Texture2D> staging; std::vector<uint8_t> last; UINT w=0,h=0; bool physicalSizeVerified=false; bool fresh=false; bool hasFrame=false; };
static std::string esc(const std::string& s){std::ostringstream o;o<<'"';for(char c:s){if(c=='"'||c=='\\')o<<'\\';o<<c;}return o<<'"',o.str();}
static std::string hrstr(HRESULT h){std::ostringstream o;o<<"0x"<<std::uppercase<<std::hex<<std::setw(8)<<std::setfill('0')<<static_cast<unsigned long>(h);return o.str();}
static std::string luidstr(const LUID& l){std::ostringstream o;o<<"0x"<<std::uppercase<<std::hex<<std::setw(8)<<std::setfill('0')<<static_cast<unsigned long>(l.HighPart)<<std::setw(8)<<static_cast<unsigned long>(l.LowPart);return o.str();}
static bool sameLuid(const LUID&a,const LUID&b){return a.HighPart==b.HighPart&&a.LowPart==b.LowPart;}
static std::string ws(const wchar_t* s);
static LONG rectWidth(const RECT&r){return r.right-r.left;}
static LONG rectHeight(const RECT&r){return r.bottom-r.top;}
static bool validRect(const RECT&r){return r.right>r.left&&r.bottom>r.top;}
static std::string rectText(const RECT&r){return "("+std::to_string(r.left)+","+std::to_string(r.top)+","+std::to_string(r.right)+","+std::to_string(r.bottom)+")";}
static std::string rectJson(const RECT&r){return "{\"left\":"+std::to_string(r.left)+",\"top\":"+std::to_string(r.top)+",\"right\":"+std::to_string(r.right)+",\"bottom\":"+std::to_string(r.bottom)+",\"width\":"+std::to_string(rectWidth(r))+",\"height\":"+std::to_string(rectHeight(r))+"}";}
static std::string bindingText(UINT ai,UINT oi,const DXGI_ADAPTER_DESC1& ad,const DXGI_OUTPUT_DESC& od,const std::string& deviceLuid={},const std::string& outputLuid={},bool confirmed=false,UINT stagingW=0,UINT stagingH=0){
 std::ostringstream o;
 o<<"adapterIndex="<<ai<<" outputIndex="<<oi<<" adapter="<<ws(ad.Description)
  <<" adapterLuid="<<luidstr(ad.AdapterLuid)<<" deviceName="<<ws(od.DeviceName)
  <<" desktop="<<rectText(od.DesktopCoordinates)
  <<" physicalSize=("<<rectWidth(od.DesktopCoordinates)<<"x"<<rectHeight(od.DesktopCoordinates)<<")"
  <<" coordinateSpace=physical-desktop-pixels";
 if(!deviceLuid.empty())o<<" deviceAdapterLuid="<<deviceLuid;
 if(!outputLuid.empty())o<<" outputAdapterLuid="<<outputLuid;
 if(stagingW!=0||stagingH!=0)o<<" stagingSize=("<<stagingW<<"x"<<stagingH<<") physicalSizeVerified="<<(stagingW==static_cast<UINT>(rectWidth(od.DesktopCoordinates))&&stagingH==static_cast<UINT>(rectHeight(od.DesktopCoordinates))?"true":"false");
 o<<" bindingConfirmed="<<(confirmed?"true":"false");
 return o.str();
}
static std::string ws(const wchar_t* s){if(!s)return {};int n=WideCharToMultiByte(CP_UTF8,0,s,-1,nullptr,0,nullptr,nullptr);if(n<=0)return {};std::string r(n,'\0');if(WideCharToMultiByte(CP_UTF8,0,s,-1,r.data(),n,nullptr,nullptr)<=0)return {};r.pop_back();return r;}
static bool overlap(const RECT&a,const RECT&b){return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;}
enum class DpiSetupScope { None, Process, Thread, AlreadyEffective };
static const char* dpiScopeText(DpiSetupScope scope){
 switch(scope){
 case DpiSetupScope::Process:return "process";
 case DpiSetupScope::Thread:return "thread";
 case DpiSetupScope::AlreadyEffective:return "already-effective";
 default:return "none";
 }
}
struct DpiApi {
 using SetProcessFn=BOOL(WINAPI*)(DPI_AWARENESS_CONTEXT);
 using GetThreadFn=DPI_AWARENESS_CONTEXT(WINAPI*)();
 using SetThreadFn=DPI_AWARENESS_CONTEXT(WINAPI*)(DPI_AWARENESS_CONTEXT);
 using AreEqualFn=BOOL(WINAPI*)(DPI_AWARENESS_CONTEXT,DPI_AWARENESS_CONTEXT);
 using GetLastErrorFn=DWORD(WINAPI*)();
 SetProcessFn setProcess;
 GetThreadFn getThread;
 SetThreadFn setThread;
 AreEqualFn areEqual;
 GetLastErrorFn getLastError;
};
static DpiApi realDpiApi(){return {SetProcessDpiAwarenessContext,GetThreadDpiAwarenessContext,SetThreadDpiAwarenessContext,AreDpiAwarenessContextsEqual,GetLastError};}
struct DpiAwarenessLease {
 DpiApi api{};
 DPI_AWARENESS_CONTEXT previous=nullptr;
 bool threadOverride=false;
 DpiAwarenessLease()=default;
 DpiAwarenessLease(const DpiAwarenessLease&)=delete;
 DpiAwarenessLease& operator=(const DpiAwarenessLease&)=delete;
 void restore(){if(threadOverride){api.setThread(previous);threadOverride=false;}}
 ~DpiAwarenessLease(){restore();}
};
struct DpiSetupInfo {
 bool ready=false;
 DpiSetupScope scope=DpiSetupScope::None;
 bool processAttempted=false;
 bool processSucceeded=false;
 DWORD processWin32Error=ERROR_SUCCESS;
 bool threadAttempted=false;
 bool threadVerified=false;
 DWORD threadWin32Error=ERROR_SUCCESS;
 std::string error;
};
static DpiSetupInfo setPerMonitorV2DpiAwareness(DpiAwarenessLease&lease,const DpiApi&api){
 DpiSetupInfo info;lease.api=api;
 info.processAttempted=true;
 if(api.setProcess(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)){
  info.processSucceeded=true;
  if(api.areEqual(api.getThread(),DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)){
   info.ready=true;info.scope=DpiSetupScope::Process;return info;
  }
 }else{
  info.processWin32Error=api.getLastError();
  if(info.processWin32Error!=ERROR_ACCESS_DENIED){
   info.error="SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2) failed win32Error="+std::to_string(info.processWin32Error)+" scope=none";
   return info;
  }
  if(api.areEqual(api.getThread(),DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)){
   info.ready=true;info.scope=DpiSetupScope::AlreadyEffective;return info;
  }
 }
 info.threadAttempted=true;
 const DPI_AWARENESS_CONTEXT previous=api.setThread(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
 if(!previous){
  info.threadWin32Error=api.getLastError();
  info.error="SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2) "+(info.processSucceeded?std::string("succeeded but effective thread was not PMv2; "):std::string("failed win32Error=")+std::to_string(info.processWin32Error)+"; ")+"SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2) failed win32Error="+std::to_string(info.threadWin32Error)+" scope=none";
  return info;
 }
 lease.previous=previous;lease.threadOverride=true;
 if(!api.areEqual(api.getThread(),DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)){
  lease.restore();
  info.error="SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2) "+(info.processSucceeded?std::string("succeeded but effective thread was not PMv2; "):std::string("failed win32Error=")+std::to_string(info.processWin32Error)+"; ")+"SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2) verification failed scope=none";
  return info;
 }
 info.threadVerified=true;info.ready=true;info.scope=DpiSetupScope::Thread;return info;
}
struct DpiMock {
 bool processSucceeds=false;
 DWORD processError=ERROR_ACCESS_DENIED;
 bool threadSucceeds=true;
 DWORD threadError=ERROR_ACCESS_DENIED;
 bool threadAppliesContext=true;
 DPI_AWARENESS_CONTEXT currentThread=DPI_AWARENESS_CONTEXT_UNAWARE;
 DWORD lastError=ERROR_SUCCESS;
 int processCalls=0;
 int threadCalls=0;
 static DpiMock* active;
};
DpiMock* DpiMock::active=nullptr;
static BOOL WINAPI mockSetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT context){auto&m=*DpiMock::active;++m.processCalls;if(!m.processSucceeds){m.lastError=m.processError;return FALSE;}m.currentThread=context;return TRUE;}
static DPI_AWARENESS_CONTEXT WINAPI mockGetThreadDpiAwarenessContext(){return DpiMock::active->currentThread;}
static DPI_AWARENESS_CONTEXT WINAPI mockSetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT context){auto&m=*DpiMock::active;const auto previous=m.currentThread;++m.threadCalls;if(!m.threadSucceeds){m.lastError=m.threadError;return nullptr;}if(context!=DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2||m.threadAppliesContext)m.currentThread=context;return previous;}
static BOOL WINAPI mockAreDpiAwarenessContextsEqual(DPI_AWARENESS_CONTEXT left,DPI_AWARENESS_CONTEXT right){return left==right;}
static DWORD WINAPI mockGetLastError(){return DpiMock::active->lastError;}
static DpiApi mockDpiApi(){return {mockSetProcessDpiAwarenessContext,mockGetThreadDpiAwarenessContext,mockSetThreadDpiAwarenessContext,mockAreDpiAwarenessContextsEqual,mockGetLastError};}
static bool dpiSelfCheck(std::string&error){
 const auto require=[](bool condition,const char*label,std::string&failure){if(!condition){failure=label;return false;}return true;};
 const auto run=[&](const char*label,DpiMock mock,DpiSetupScope expectedScope,bool expectedReady,int expectedThreadCalls,bool expectHeld,bool expectRestored){
  const auto initial=mock.currentThread;bool held=false;
  {DpiMock::active=&mock;DpiAwarenessLease lease;const auto result=setPerMonitorV2DpiAwareness(lease,mockDpiApi());held=result.ready&&result.scope==DpiSetupScope::Thread&&mock.currentThread==DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2; if(!require(result.ready==expectedReady,label,error))return false;if(!require(result.scope==expectedScope,label,error))return false;if(!require(mock.threadCalls==expectedThreadCalls,label,error))return false;if(!require(held==expectHeld,label,error))return false;}
  DpiMock::active=nullptr;return require((mock.currentThread==initial)==expectRestored,label,error);
 };
 DpiMock processSuccess;processSuccess.processSucceeds=true;if(!run("process-success",processSuccess,DpiSetupScope::Process,true,0,false,false))return false;
 DpiMock alreadyEffective;alreadyEffective.currentThread=DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2;if(!run("process-rejected-already-v2",alreadyEffective,DpiSetupScope::AlreadyEffective,true,0,false,true))return false;
 DpiMock threadSuccess;if(!run("process-rejected-thread-success",threadSuccess,DpiSetupScope::Thread,true,1,true,true))return false;
 DpiMock threadFailure;threadFailure.threadSucceeds=false;if(!run("thread-failure",threadFailure,DpiSetupScope::None,false,1,false,true))return false;
 DpiMock verificationFailure;verificationFailure.threadAppliesContext=false;if(!run("thread-verification-failure",verificationFailure,DpiSetupScope::None,false,2,false,true))return false;
 return true;
}
static constexpr uint64_t kJsSafeIntegerMax=9007199254740991ULL;
static constexpr uint64_t kMaxCaptureBytes=512ULL*1024ULL*1024ULL;
static constexpr size_t kMaxRequestLineBytes=16*1024;
static std::string jsonError(uint64_t id,const char* e,const char* code=nullptr){
 std::string result="{\"id\":"+std::to_string(id)+",\"error\":"+esc(e);
 if(code){result+=",\"code\":"+esc(code)+",\"recoverable\":true,\"action\":\"reinitialize\"";}
 return result+"}\n";
}
static const char* recoveryCode(HRESULT hr){
 switch(hr){
 case DXGI_ERROR_ACCESS_LOST:return "DXGI_ACCESS_LOST";
 case DXGI_ERROR_DEVICE_REMOVED:return "DXGI_DEVICE_REMOVED";
 case DXGI_ERROR_DEVICE_RESET:return "DXGI_DEVICE_RESET";
 case DXGI_ERROR_DEVICE_HUNG:return "DXGI_DEVICE_HUNG";
 default:return nullptr;
 }
}
static bool digit(char c){return c>='0'&&c<='9';}
static bool hexDigit(char c,uint32_t&v){if(c>='0'&&c<='9'){v=static_cast<uint32_t>(c-'0');return true;}if(c>='a'&&c<='f'){v=static_cast<uint32_t>(c-'a'+10);return true;}if(c>='A'&&c<='F'){v=static_cast<uint32_t>(c-'A'+10);return true;}return false;}
static bool appendUtf8(std::string&out,uint32_t cp){
 if(cp>0x10FFFF||(cp>=0xD800&&cp<=0xDFFF))return false;
 if(cp<=0x7F)out.push_back(static_cast<char>(cp));
 else if(cp<=0x7FF){out.push_back(static_cast<char>(0xC0|(cp>>6)));out.push_back(static_cast<char>(0x80|(cp&0x3F)));}
 else if(cp<=0xFFFF){out.push_back(static_cast<char>(0xE0|(cp>>12)));out.push_back(static_cast<char>(0x80|((cp>>6)&0x3F)));out.push_back(static_cast<char>(0x80|(cp&0x3F)));}
 else{out.push_back(static_cast<char>(0xF0|(cp>>18)));out.push_back(static_cast<char>(0x80|((cp>>12)&0x3F)));out.push_back(static_cast<char>(0x80|((cp>>6)&0x3F)));out.push_back(static_cast<char>(0x80|(cp&0x3F)));}
 return true;
}
struct JsonReader{
 const std::string&text;size_t pos=0;
 void whitespace(){while(pos<text.size()&&(text[pos]==' '||text[pos]=='\t'||text[pos]=='\r'||text[pos]=='\n'))++pos;}
 bool consume(char expected){whitespace();if(pos>=text.size()||text[pos]!=expected)return false;++pos;return true;}
 bool stringValue(std::string&out){
  whitespace();if(pos>=text.size()||text[pos]!='"')return false;++pos;out.clear();
  while(pos<text.size()){
   const unsigned char c=static_cast<unsigned char>(text[pos++]);
   if(c=='"')return true;
   if(c<0x20)return false;
   if(c!='\\'){out.push_back(static_cast<char>(c));continue;}
   if(pos>=text.size())return false;const char e=text[pos++];
   switch(e){
   case '"':case '\\':case '/':out.push_back(e);break;
   case 'b':out.push_back('\b');break;case 'f':out.push_back('\f');break;case 'n':out.push_back('\n');break;case 'r':out.push_back('\r');break;case 't':out.push_back('\t');break;
   case 'u':{
    uint32_t cp=0,n=0;for(int i=0;i<4;++i){if(pos>=text.size()||!hexDigit(text[pos++],n))return false;cp=(cp<<4)|n;}
    if(cp>=0xD800&&cp<=0xDBFF){
     if(pos+6>text.size()||text[pos++]!='\\'||text[pos++]!='u')return false;uint32_t low=0;for(int i=0;i<4;++i){if(!hexDigit(text[pos++],n))return false;low=(low<<4)|n;}if(low<0xDC00||low>0xDFFF)return false;cp=0x10000+((cp-0xD800)<<10)+(low-0xDC00);
    }else if(cp>=0xDC00&&cp<=0xDFFF)return false;
    if(!appendUtf8(out,cp))return false;break;
   }
   default:return false;
   }
  }
  return false;
 }
 bool integerValue(int64_t&out){
  whitespace();const size_t start=pos;bool negative=false;if(pos<text.size()&&text[pos]=='-'){negative=true;++pos;}
  if(pos>=text.size()||!digit(text[pos])){pos=start;return false;}
  uint64_t magnitude=0;if(text[pos]=='0'){++pos;if(pos<text.size()&&digit(text[pos])){pos=start;return false;}}
  else while(pos<text.size()&&digit(text[pos])){const uint64_t d=static_cast<uint64_t>(text[pos++]-'0');if(magnitude>(std::numeric_limits<uint64_t>::max()-d)/10){pos=start;return false;}magnitude=magnitude*10+d;}
  if(pos<text.size()&&(text[pos]=='.'||text[pos]=='e'||text[pos]=='E')){pos=start;return false;}
  if(negative){const uint64_t minMagnitude=static_cast<uint64_t>(std::numeric_limits<int64_t>::max())+1; if(magnitude>minMagnitude){pos=start;return false;}out=magnitude==minMagnitude?std::numeric_limits<int64_t>::min():-static_cast<int64_t>(magnitude);}
  else{if(magnitude>static_cast<uint64_t>(std::numeric_limits<int64_t>::max())){pos=start;return false;}out=static_cast<int64_t>(magnitude);}
  return true;
 }
 bool end(){whitespace();return pos==text.size();}
};
enum class RequestOp { None, Init, Capture, Close };
struct Request{uint64_t id=0;RequestOp op=RequestOp::None;int64_t x=0,y=0,width=0,height=0;bool hasId=false,hasOp=false,hasX=false,hasY=false,hasWidth=false,hasHeight=false;};
static bool seenKey(const std::vector<std::string>&keys,const std::string&key){return std::find(keys.begin(),keys.end(),key)!=keys.end();}
static bool parseRequest(const std::string&text,Request&request,std::string&error){
 JsonReader reader{text};std::vector<std::string>keys;if(!reader.consume('{')){error="object required";return false;}reader.whitespace();if(reader.pos<text.size()&&text[reader.pos]=='}'){error="request fields required";return false;}
 while(true){
  std::string key;if(!reader.stringValue(key)){error="invalid object key";return false;}if(seenKey(keys,key)){error="duplicate field";return false;}keys.push_back(key);if(!reader.consume(':')){error="missing field separator";return false;}
  if(key=="id"){int64_t value;if(!reader.integerValue(value)||value<=0){error="invalid id";return false;}request.id=static_cast<uint64_t>(value);request.hasId=true;}
  else if(key=="op"){std::string value;if(!reader.stringValue(value)){error="invalid op";return false;}if(value=="init")request.op=RequestOp::Init;else if(value=="capture")request.op=RequestOp::Capture;else if(value=="close")request.op=RequestOp::Close;else{error="unknown operation";return false;}request.hasOp=true;}
  else if(key=="x"){if(!reader.integerValue(request.x)){error="invalid x";return false;}request.hasX=true;}
  else if(key=="y"){if(!reader.integerValue(request.y)){error="invalid y";return false;}request.hasY=true;}
  else if(key=="width"){if(!reader.integerValue(request.width)){error="invalid width";return false;}request.hasWidth=true;}
  else if(key=="height"){if(!reader.integerValue(request.height)){error="invalid height";return false;}request.hasHeight=true;}
  else{error="unknown field";return false;}
  reader.whitespace();if(reader.pos<text.size()&&text[reader.pos]=='}'){++reader.pos;break;}if(!reader.consume(',')){error="missing object separator";return false;}reader.whitespace();if(reader.pos<text.size()&&text[reader.pos]=='}'){error="trailing object separator";return false;}
 }
 if(!reader.end()){error="trailing request bytes";return false;}return true;
}
static bool payloadWithinLimit(int64_t width,int64_t height){if(width<=0||height<=0)return false;const uint64_t w=static_cast<uint64_t>(width),h=static_cast<uint64_t>(height);return w<=kMaxCaptureBytes/4&&h<=kMaxCaptureBytes/(4*w);}
static bool validateRequest(const Request&request,std::string&error){
 if(!request.hasId||request.id==0||request.id>kJsSafeIntegerMax){error="id must be a positive safe integer";return false;}if(!request.hasOp){error="operation required";return false;}
 if(request.op==RequestOp::Init){
  if(!request.hasX||!request.hasY||!request.hasWidth||!request.hasHeight){error="init rectangle fields required";return false;}if(request.x<std::numeric_limits<LONG>::min()||request.x>std::numeric_limits<LONG>::max()||request.y<std::numeric_limits<LONG>::min()||request.y>std::numeric_limits<LONG>::max()||request.width<=0||request.height<=0){error="invalid init rectangle";return false;}
  if(!payloadWithinLimit(request.width,request.height)){error="init rectangle exceeds capture size limit";return false;}const int64_t right=request.x+request.width,bottom=request.y+request.height;if(right<request.x||bottom<request.y||right>std::numeric_limits<LONG>::max()||bottom>std::numeric_limits<LONG>::max()){error="init rectangle exceeds physical desktop coordinate range";return false;}return true;
 }
 if(request.op==RequestOp::Capture){
  if(request.hasX||request.hasY){error="capture does not accept x/y";return false;}if(request.hasWidth!=request.hasHeight){error="capture width and height must be paired";return false;}if(request.hasWidth&&(!payloadWithinLimit(request.width,request.height))){error="capture dimensions exceed capture size limit";return false;}return true;
 }
 if(request.op==RequestOp::Close){if(request.hasX||request.hasY||request.hasWidth||request.hasHeight){error="close does not accept rectangle fields";return false;}return true;}
 error="unknown operation";return false;
}
enum class LineReadResult { End, Line, TooLong };
static LineReadResult readRequestLine(std::istream&input,std::string&line){line.clear();char c;while(input.get(c)){if(c=='\n')return line.size()>kMaxRequestLineBytes?LineReadResult::TooLong:LineReadResult::Line;if(line.size()>=kMaxRequestLineBytes){while(input.get(c)&&c!='\n'){}return LineReadResult::TooLong;}line.push_back(c);}return line.empty()?LineReadResult::End:LineReadResult::Line;}
static bool requestSelfCheck(std::string&error,size_t&caseCount){
 struct Case{const char*text;bool valid;};
 const Case cases[]={
  {" { \"height\" : 2, \"op\" : \"init\", \"id\" : 1, \"width\" : 3, \"y\" : -4, \"x\" : -5 } ",true},{"{\"id\":2,\"op\":\"capture\"}",true},{"{\"op\":\"close\",\"id\":3}",true},{"{\"id\":4,\"op\":\"capture\",\"width\":3,\"height\":2}",true},
  {"{\"id\":5,\"op\":\"capture\"} trailing",false},{"{\"id\":6,\"op\":\"close\",\"id\":7}",false},{"{\"id\":8,\"op\":\"init\",\"x\":0,\"y\":0,\"width\":1}",false},{"{\"id\":9,\"op\":\"wat\"}",false},{"{\"id\":10,\"op\":\"init\",\"x\":0,\"y\":0,\"width\":1,\"height\":1,\"extra\":1}",false},{"{\"id\":11.0,\"op\":\"close\"}",false},{"{\"id\":12,\"op\":\"close\",}",false},{"{\"id\":13,\"op\":true}",false},{"{\"id\":14,\"op\":\"capture\",\"width\":1}",false},{"{\"id\":9007199254740992,\"op\":\"close\"}",false},{"{\"id\":15,\"op\":\"capture\",\"x\":0}",false},{"{\"id\":16,\"op\":\"init\",\"x\":0,\"y\":0,\"width\":100000,\"height\":100000}",false},{"{\"id\":17,\"op\":\"close\"}x",false},{"{\"id\":18,\"op\":\"init\",\"x\":1,\"y\":0,\"width\":9223372036854775807,\"height\":1}",false},{"{\"id\":18,\"op\":\"\\uD800\"}",false},{"{\"id\":19,\"op\":\"close\",\"bad\\u000a\":1}",false}
 };
 caseCount=sizeof(cases)/sizeof(cases[0]);
 for(const auto&test:cases){Request request;std::string parseError;if(parseRequest(test.text,request,parseError)){std::string validationError;const bool valid=validateRequest(request,validationError);if(valid!=test.valid){error=std::string("request self-check ")+(test.valid?"accepted case rejected":"rejected case accepted");return false;}}else if(test.valid){error="request self-check valid case rejected";return false;}}
 return true;
}
struct Worker { std::vector<Output> outputs; RECT region{}; bool initialized=false;
 bool init(const RECT&r,std::string&err){
  region=r;outputs.clear();initialized=false;
  ComPtr<IDXGIFactory1> f;HRESULT hr=CreateDXGIFactory1(IID_PPV_ARGS(&f));
  if(FAILED(hr)){err="CreateDXGIFactory1 failed hresult="+hrstr(hr);return false;}
  for(UINT ai=0;;++ai){
   ComPtr<IDXGIAdapter1>a;hr=f->EnumAdapters1(ai,&a);
   if(hr==DXGI_ERROR_NOT_FOUND)break;
   if(FAILED(hr)){err="EnumAdapters1 failed hresult="+hrstr(hr)+" adapterIndex="+std::to_string(ai);return false;}
   DXGI_ADAPTER_DESC1 ad{};hr=a->GetDesc1(&ad);
   if(FAILED(hr)){err="GetDesc1(adapter) failed hresult="+hrstr(hr)+" adapterIndex="+std::to_string(ai);return false;}
   ComPtr<IDXGIOutput>o;
   for(UINT oi=0;;++oi){
    hr=a->EnumOutputs(oi,&o);if(hr==DXGI_ERROR_NOT_FOUND)break;
    DXGI_OUTPUT_DESC d{};
    if(SUCCEEDED(hr))hr=o->GetDesc(&d);
    std::string bind=bindingText(ai,oi,ad,d);
    if(FAILED(hr)){err="EnumOutputs/GetDesc failed hresult="+hrstr(hr)+" "+bind;return false;}
     if(!validRect(d.DesktopCoordinates)){err="invalid physical desktop rectangle "+bind;return false;}
     if(!d.AttachedToDesktop||!overlap(d.DesktopCoordinates,region)){o.Reset();continue;}
     if(d.Rotation!=DXGI_MODE_ROTATION_IDENTITY){err="unsupported output rotation (only identity is supported) rotation="+std::to_string(static_cast<int>(d.Rotation))+" "+bind;return false;}
    Output x;x.name=d.DeviceName;x.desktop=d.DesktopCoordinates;
    D3D_FEATURE_LEVEL fl{};hr=D3D11CreateDevice(a.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&x.dev,&fl,&x.ctx);
    if(FAILED(hr)){err="D3D11CreateDevice failed hresult="+hrstr(hr)+" "+bind;return false;}
    ComPtr<IDXGIDevice>dxgiDevice;hr=x.dev.As(&dxgiDevice);
    if(FAILED(hr)){err="device QueryInterface(IDXGIDevice) failed hresult="+hrstr(hr)+" "+bind;return false;}
    ComPtr<IDXGIAdapter>deviceAdapter;hr=dxgiDevice->GetAdapter(&deviceAdapter);
    if(FAILED(hr)){err="IDXGIDevice::GetAdapter failed hresult="+hrstr(hr)+" "+bind;return false;}
    ComPtr<IDXGIAdapter1>deviceAdapter1;hr=deviceAdapter.As(&deviceAdapter1);
    if(FAILED(hr)){err="device adapter QueryInterface(IDXGIAdapter1) failed hresult="+hrstr(hr)+" "+bind;return false;}
    DXGI_ADAPTER_DESC1 dad{};hr=deviceAdapter1->GetDesc1(&dad);
    if(FAILED(hr)){err="GetDesc1(device adapter) failed hresult="+hrstr(hr)+" "+bind;return false;}
    ComPtr<IDXGIAdapter1>outputAdapter;hr=o->GetParent(IID_PPV_ARGS(&outputAdapter));
    if(FAILED(hr)){err="IDXGIOutput::GetParent adapter failed hresult="+hrstr(hr)+" "+bind;return false;}
    DXGI_ADAPTER_DESC1 oad{};hr=outputAdapter->GetDesc1(&oad);
    if(FAILED(hr)){err="GetDesc1(output adapter) failed hresult="+hrstr(hr)+" "+bind;return false;}
    const std::string deviceLuid=luidstr(dad.AdapterLuid),outputLuid=luidstr(oad.AdapterLuid);
    const bool confirmed=sameLuid(ad.AdapterLuid,dad.AdapterLuid)&&sameLuid(ad.AdapterLuid,oad.AdapterLuid);
    bind=bindingText(ai,oi,ad,d,deviceLuid,outputLuid,confirmed);x.binding=bind;
    if(!confirmed){err="adapter/device/output binding mismatch "+bind;return false;}
    ComPtr<IDXGIOutput1>output1;hr=o.As(&output1);
    if(FAILED(hr)){err="IDXGIOutput QueryInterface(IDXGIOutput1) failed hresult="+hrstr(hr)+" "+bind;return false;}
    hr=output1->DuplicateOutput(x.dev.Get(),&x.dup);
    if(FAILED(hr)){err="DuplicateOutput failed hresult="+hrstr(hr)+" "+bind;return false;}
    D3D11_TEXTURE2D_DESC td{};td.Width=static_cast<UINT>(rectWidth(d.DesktopCoordinates));td.Height=static_cast<UINT>(rectHeight(d.DesktopCoordinates));td.Format=DXGI_FORMAT_B8G8R8A8_UNORM;td.ArraySize=1;td.MipLevels=1;td.SampleDesc.Count=1;td.Usage=D3D11_USAGE_STAGING;td.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
    hr=x.dev->CreateTexture2D(&td,nullptr,&x.staging);
    if(FAILED(hr)){err="Create staging failed hresult="+hrstr(hr)+" "+bind;return false;}
     D3D11_TEXTURE2D_DESC actual{};x.staging->GetDesc(&actual);x.w=actual.Width;x.h=actual.Height;
     if(actual.Format!=DXGI_FORMAT_B8G8R8A8_UNORM){err="staging format is not BGRA8 format="+std::to_string(static_cast<int>(actual.Format))+" "+bind;return false;}
    x.physicalSizeVerified=x.w==td.Width&&x.h==td.Height&&x.w==static_cast<UINT>(rectWidth(x.desktop))&&x.h==static_cast<UINT>(rectHeight(x.desktop));
    x.binding=bindingText(ai,oi,ad,d,deviceLuid,outputLuid,confirmed,x.w,x.h);
    if(!x.physicalSizeVerified){err="physical staging size mismatch requestedDesktop="+rectText(x.desktop)+" stagingSize=("+std::to_string(x.w)+"x"+std::to_string(x.h)+") "+x.binding;return false;}
    x.last.resize((size_t)x.w*x.h*4);outputs.push_back(std::move(x));o.Reset();
   }
  }
  if(outputs.empty()){err="region has no attached DXGI output requestedRegion="+rectText(region)+" hresult="+hrstr(DXGI_ERROR_NOT_FOUND);return false;}
  initialized=true;return true;
 }
  bool capture(std::vector<uint8_t>&out,bool&fresh,std::string&err,std::string&errorCode){
    errorCode.clear();
    if(!initialized){err="worker is not initialized";return false;}
    const auto fail=[&](HRESULT hr,const std::string&message)->bool{
      if(const char* code=recoveryCode(hr)){initialized=false;outputs.clear();errorCode=code;}
      err=message;return false;
    };
    // Until every output has a valid desktop frame, wait within this capture's deadline.
    // Later timeouts can reuse cached frames. Aggregate fresh means at least one output updated.
    const size_t regionWidth=static_cast<size_t>(region.right-region.left);
    out.assign(regionWidth*static_cast<size_t>(region.bottom-region.top)*4,0);fresh=false;
    for(auto&x:outputs)x.fresh=false;
    const auto deadline=std::chrono::steady_clock::now()+std::chrono::milliseconds(1000);
    bool allReady=false;
    while(!allReady){
     allReady=true;
     for(auto&x:outputs){
      const auto now=std::chrono::steady_clock::now();
      if(now>=deadline){allReady=false;break;}
      const auto remaining=std::chrono::duration_cast<std::chrono::milliseconds>(deadline-now).count();
      const UINT timeout=static_cast<UINT>((std::max)(1LL,(std::min)(50LL,remaining)));
      DXGI_OUTDUPL_FRAME_INFO fi{};ComPtr<IDXGIResource> res;HRESULT hr=x.dup->AcquireNextFrame(timeout,&fi,&res);
      if(hr==DXGI_ERROR_WAIT_TIMEOUT){
       if(!x.hasFrame)allReady=false;
      }else if(FAILED(hr)){return fail(hr,"AcquireNextFrame failed hresult="+hrstr(hr));
      }else{
       // Every successful acquisition must release the frame, even for pointer-only
       // updates. Do not mark the cached pixels valid or fresh for those updates.
       const auto releaseFrame=[&](const char*context)->bool{const HRESULT releaseHr=x.dup->ReleaseFrame();if(FAILED(releaseHr)){fail(releaseHr,std::string("ReleaseFrame failed ")+context+" hresult="+hrstr(releaseHr));return false;}return true;};
       if(fi.AccumulatedFrames==0||!res){
        if(!releaseFrame("for pointer-only frame"))return false;
       }else{
        ComPtr<ID3D11Texture2D> tex;const HRESULT textureHr=res.As(&tex);
        if(FAILED(textureHr)){if(!releaseFrame("after frame texture conversion"))return false;return fail(textureHr,"frame texture unavailable");}
        D3D11_TEXTURE2D_DESC frameDesc{};tex->GetDesc(&frameDesc);
        if(frameDesc.Width!=x.w||frameDesc.Height!=x.h){if(!releaseFrame("after frame size validation"))return false;err="frame physical size mismatch desktop="+rectText(x.desktop)+" stagingSize=("+std::to_string(x.w)+"x"+std::to_string(x.h)+") frameSize=("+std::to_string(frameDesc.Width)+"x"+std::to_string(frameDesc.Height)+")";return false;}
        if(frameDesc.Format!=DXGI_FORMAT_B8G8R8A8_UNORM){if(!releaseFrame("after frame format validation"))return false;err="frame format is not BGRA8 format="+std::to_string(static_cast<int>(frameDesc.Format));return false;}
        x.ctx->CopyResource(x.staging.Get(),tex.Get());
        x.ctx->Flush();
        D3D11_MAPPED_SUBRESOURCE m{};const HRESULT mapHr=x.ctx->Map(x.staging.Get(),0,D3D11_MAP_READ,0,&m);if(FAILED(mapHr)){if(!releaseFrame("after staging map failure"))return false;return fail(mapHr,"Map staging failed");}
        // D3D can pad staging rows; copy only the tightly packed BGRA bytes per row.
        const size_t rowBytes=static_cast<size_t>(x.w)*4;const bool badRowPitch=m.pData==nullptr||m.RowPitch<rowBytes;
        if(!badRowPitch)for(UINT y=0;y<x.h;++y)memcpy(x.last.data()+static_cast<size_t>(y)*rowBytes,static_cast<uint8_t*>(m.pData)+static_cast<size_t>(y)*m.RowPitch,rowBytes);
        x.ctx->Unmap(x.staging.Get(),0);
        if(badRowPitch){if(!releaseFrame("after row-pitch validation"))return false;err="invalid staging row pitch";return false;}
        if(!releaseFrame("after valid desktop frame"))return false;
        x.fresh=true;x.hasFrame=true;fresh=true;
       }
       if(!x.hasFrame)allReady=false;
      }
     }
     if(!allReady&&std::chrono::steady_clock::now()>=deadline){err="no valid desktop frame yet";return false;}
    }
    for(auto&x:outputs){
     const int lx=(std::max)(region.left,x.desktop.left),ty=(std::max)(region.top,x.desktop.top),rx=(std::min)(region.right,x.desktop.right),by=(std::min)(region.bottom,x.desktop.bottom);
     for(int y=ty;y<by;++y)memcpy(out.data()+(static_cast<size_t>(y-region.top)*regionWidth+static_cast<size_t>(lx-region.left))*4,x.last.data()+(static_cast<size_t>(y-x.desktop.top)*x.w+static_cast<size_t>(lx-x.desktop.left))*4,static_cast<size_t>(rx-lx)*4);
    }
    return true;
   }
};
 int wmain(int argc,wchar_t** argv){
  if(argc==2&&std::wcscmp(argv[1],L"--dpi-self-check")==0){std::string error;const bool passed=dpiSelfCheck(error);std::cout<<"{\"status\":\""<<(passed?"ok":"failed")<<"\",\"test\":\"dpi-setup\",\"cases\":5,\"passed\":"<<(passed?"true":"false")<<",\"pixelsPersisted\":false";if(!passed)std::cout<<",\"error\":"<<esc(error);std::cout<<"}\n";return passed?0:1;}
 if(argc==2&&std::wcscmp(argv[1],L"--request-self-check")==0){std::string error;size_t caseCount=0;const bool passed=requestSelfCheck(error,caseCount);std::cout<<"{\"status\":\""<<(passed?"ok":"failed")<<"\",\"test\":\"request-schema\",\"cases\":"<<caseCount<<",\"passed\":"<<(passed?"true":"false")<<",\"pixelsPersisted\":false";if(!passed)std::cout<<",\"error\":"<<esc(error);std::cout<<"}\n";return passed?0:1;}
  if(_setmode(_fileno(stdout),_O_BINARY)==-1)return 1;
 SetConsoleOutputCP(CP_UTF8);DpiAwarenessLease dpiLease;const DpiApi dpiApi=realDpiApi();const DpiSetupInfo dpiSetup=setPerMonitorV2DpiAwareness(dpiLease,dpiApi);Worker w;std::string line;
 while(true){
  const LineReadResult read=readRequestLine(std::cin,line);if(read==LineReadResult::End)break;if(read==LineReadResult::TooLong){std::cout<<jsonError(0,"invalid request: request line exceeds size limit")<<std::flush;continue;}
  Request request;std::string requestError;if(!parseRequest(line,request,requestError)||!validateRequest(request,requestError)){const uint64_t id=request.hasId?request.id:0;const std::string error="invalid request: "+requestError;std::cout<<jsonError(id,error.c_str())<<std::flush;continue;}
  const uint64_t id=request.id;if(!dpiSetup.ready){std::cout<<jsonError(id,dpiSetup.error.c_str())<<std::flush;continue;}
  if(request.op==RequestOp::Init){
   const LONG left=static_cast<LONG>(request.x),top=static_cast<LONG>(request.y),right=static_cast<LONG>(request.x+request.width),bottom=static_cast<LONG>(request.y+request.height);std::string e;w.outputs.clear();RECT r{left,top,right,bottom};
   if(!w.init(r,e))std::cout<<jsonError(id,e.c_str())<<std::flush;
   else{
    std::cout<<"{\"id\":"<<id<<",\"status\":\"ready\",\"backend\":\"dxgi\",\"dpiAwareness\":\"per-monitor-v2\",\"dpiScope\":\""<<dpiScopeText(dpiSetup.scope)<<"\",\"coordinateSpace\":\"physical-desktop-pixels\",\"requestedRegion\":"<<rectJson(w.region)<<",\"outputs\":"<<w.outputs.size()<<",\"physicalOutputs\":[";
    for(size_t i=0;i<w.outputs.size();++i){if(i)std::cout<<',';const auto&x=w.outputs[i];std::cout<<"{\"deviceName\":"<<esc(ws(x.name.c_str()))<<",\"desktop\":"<<rectJson(x.desktop)<<",\"stagingWidth\":"<<x.w<<",\"stagingHeight\":"<<x.h<<",\"physicalSizeVerified\":"<<(x.physicalSizeVerified?"true":"false")<<"}";}
    std::cout<<"],\"physicalSizeVerified\":true,\"bindings\":[";
    for(size_t i=0;i<w.outputs.size();++i){if(i)std::cout<<',';std::cout<<esc(w.outputs[i].binding);}
    std::cout<<"]}\n"<<std::flush;
   }
  }else if(request.op==RequestOp::Capture){
   if(!w.initialized){std::cout<<jsonError(id,"worker is not initialized")<<std::flush;continue;}
   if(request.hasWidth&&(request.width!=rectWidth(w.region)||request.height!=rectHeight(w.region))){std::cout<<jsonError(id,"capture dimensions do not match initialized region")<<std::flush;continue;}
    std::vector<uint8_t>b;bool fresh=false;std::string e,errorCode;
    if(!w.capture(b,fresh,e,errorCode)){std::cout<<jsonError(id,e.c_str(),errorCode.empty()?nullptr:errorCode.c_str())<<std::flush;continue;}
   std::cout<<"{\"id\":"<<id<<",\"kind\":\"binary\",\"byteLength\":"<<b.size()<<",\"fresh\":"<<(fresh?"true":"false")<<"}\n"<<std::flush;
   std::cout.write((char*)b.data(),b.size());std::cout.flush();
  }else if(request.op==RequestOp::Close){
   std::cout<<"{\"id\":"<<id<<",\"status\":\"closed\"}\n"<<std::flush;break;
  }
 }
 return dpiSetup.ready?0:1;
}
