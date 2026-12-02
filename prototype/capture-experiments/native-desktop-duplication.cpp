#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>

#include <cstdint>
#include <algorithm>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "ole32.lib")

namespace {

template <typename T>
class ComPtr {
public:
    ComPtr() = default;
    ComPtr(const ComPtr&) = delete;
    ComPtr& operator=(const ComPtr&) = delete;
    ~ComPtr() { reset(); }

    T* get() const { return value_; }
    T** put() {
        reset();
        return &value_;
    }
    T* operator->() const { return value_; }
    explicit operator bool() const { return value_ != nullptr; }

    void reset() {
        if (value_) {
            value_->Release();
            value_ = nullptr;
        }
    }

private:
    T* value_ = nullptr;
};

std::string JsonEscape(const std::string& value) {
    std::ostringstream output;
    output << '"';
    for (const unsigned char character : value) {
        switch (character) {
        case '"': output << "\\\""; break;
        case '\\': output << "\\\\"; break;
        case '\b': output << "\\b"; break;
        case '\f': output << "\\f"; break;
        case '\n': output << "\\n"; break;
        case '\r': output << "\\r"; break;
        case '\t': output << "\\t"; break;
        default:
            if (character < 0x20) {
                output << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<unsigned>(character) << std::dec;
            } else {
                output << character;
            }
            break;
        }
    }
    output << '"';
    return output.str();
}

std::string Utf8(const wchar_t* value) {
    if (!value) return {};
    const int required = WideCharToMultiByte(CP_UTF8, 0, value, -1, nullptr, 0, nullptr, nullptr);
    if (required <= 1) return {};
    std::string result(static_cast<size_t>(required), '\0');
    if (WideCharToMultiByte(CP_UTF8, 0, value, -1, result.data(), required, nullptr, nullptr) <= 0) return {};
    result.resize(static_cast<size_t>(required - 1));
    return result;
}

std::string HResult(HRESULT value) {
    std::ostringstream output;
    output << "0x" << std::uppercase << std::hex << std::setw(8) << std::setfill('0') << static_cast<unsigned long>(value);
    return output.str();
}

std::string RotationName(DXGI_MODE_ROTATION rotation) {
    switch (rotation) {
    case DXGI_MODE_ROTATION_IDENTITY: return "identity";
    case DXGI_MODE_ROTATION_ROTATE90: return "rotate90";
    case DXGI_MODE_ROTATION_ROTATE180: return "rotate180";
    case DXGI_MODE_ROTATION_ROTATE270: return "rotate270";
    default: return "unspecified";
    }
}

std::string JsonStatus(const char* status, const char* operation, HRESULT result) {
    std::ostringstream output;
    output << "{\"status\":" << JsonEscape(status)
           << ",\"route\":\"DXGI Desktop Duplication\""
           << ",\"operation\":" << JsonEscape(operation)
           << ",\"hresult\":" << JsonEscape(HResult(result))
           << ",\"nativeReadbackAttempted\":false"
           << ",\"pixelsPersisted\":false"
           << ",\"acceptancePassed\":false"
           << "}";
    return output.str();
}

class DpiAwarenessScope {
public:
    DpiAwarenessScope() {
        SetLastError(ERROR_SUCCESS);
        previous_ = SetThreadDpiAwarenessContext(reinterpret_cast<DPI_AWARENESS_CONTEXT>(-4));
        changed_ = previous_ != nullptr;
    }

    DpiAwarenessScope(const DpiAwarenessScope&) = delete;
    DpiAwarenessScope& operator=(const DpiAwarenessScope&) = delete;
    bool ready() const { return changed_; }

    ~DpiAwarenessScope() {
        if (changed_) SetThreadDpiAwarenessContext(previous_);
    }

private:
    DPI_AWARENESS_CONTEXT previous_ = nullptr;
    bool changed_ = false;
};

struct Options {
    enum class Mode { SelfCheck, ListOutputs, WindowGeometry, Capability, Capture } mode = Mode::Capability;
    enum class FixturePattern { Complex, Gradient, FlatGray, FlatRed, FlatGreen, FlatBlue } fixturePattern = FixturePattern::Complex;
    uintptr_t windowHandle = 0;
    UINT windowProcessId = 0;
    UINT adapterIndex = 0;
    UINT outputIndex = 0;
    UINT adapterVendorId = 0;
    UINT adapterDeviceId = 0;
    bool adapterIndexSpecified = false;
    bool outputIndexSpecified = false;
    bool adapterVendorIdSpecified = false;
    bool adapterDeviceIdSpecified = false;
    bool allowIndexFallback = false;
    bool outputDeviceNameSpecified = false;
    std::wstring outputDeviceName;
    UINT timeoutMs = 3000;
    bool readbackMeta = false;
    bool regionSpecified = false;
    UINT regionX = 0;
    UINT regionY = 0;
    UINT regionWidth = 0;
    UINT regionHeight = 0;
    bool fixtureComparison = false;
    bool diagnoseFixtureOffsets = false;
    UINT fixtureOffsetX = 0;
    UINT fixtureOffsetY = 0;
    UINT fixtureWidth = 512;
    UINT fixtureHeight = 320;
};

struct AdapterRecord {
    UINT index = 0;
    DXGI_ADAPTER_DESC1 description{};
    std::vector<DXGI_OUTPUT_DESC> outputs;
};

struct SelectedOutput {
    UINT adapterIndex = 0;
    UINT outputIndex = 0;
    DXGI_ADAPTER_DESC1 adapter{};
    DXGI_OUTPUT_DESC output{};
    const char* selectionBasis = "index-fallback";
};

bool SameDeviceName(const wchar_t* left, const std::wstring& right) {
    return left && _wcsicmp(left, right.c_str()) == 0;
}

HRESULT EnumerateAdaptersAndOutputs(IDXGIFactory1* factory, std::vector<AdapterRecord>* records) {
    if (!factory || !records) return E_INVALIDARG;
    records->clear();
    for (UINT adapterIndex = 0;; ++adapterIndex) {
        ComPtr<IDXGIAdapter1> adapter;
        HRESULT hr = factory->EnumAdapters1(adapterIndex, adapter.put());
        if (hr == DXGI_ERROR_NOT_FOUND) return S_OK;
        if (FAILED(hr)) return hr;
        AdapterRecord record;
        record.index = adapterIndex;
        hr = adapter->GetDesc1(&record.description);
        if (FAILED(hr)) return hr;
        for (UINT outputIndex = 0;; ++outputIndex) {
            ComPtr<IDXGIOutput> output;
            hr = adapter->EnumOutputs(outputIndex, output.put());
            if (hr == DXGI_ERROR_NOT_FOUND) break;
            if (FAILED(hr)) return hr;
            DXGI_OUTPUT_DESC outputDescription{};
            hr = output->GetDesc(&outputDescription);
            if (FAILED(hr)) return hr;
            record.outputs.push_back(outputDescription);
        }
        records->push_back(record);
    }
}

std::string AdapterJson(const AdapterRecord& adapter, bool includeOutputs) {
    std::ostringstream output;
    output << "{\"adapterIndex\":" << adapter.index
           << ",\"description\":" << JsonEscape(Utf8(adapter.description.Description))
           << ",\"vendorId\":" << adapter.description.VendorId
           << ",\"deviceId\":" << adapter.description.DeviceId
           << ",\"subSysId\":" << adapter.description.SubSysId
           << ",\"revision\":" << adapter.description.Revision
           << ",\"outputCount\":" << adapter.outputs.size();
    if (includeOutputs) {
        output << ",\"outputs\":[";
        for (size_t index = 0; index < adapter.outputs.size(); ++index) {
            if (index != 0) output << ',';
            const DXGI_OUTPUT_DESC& item = adapter.outputs[index];
            output << "{\"outputIndex\":" << index
                   << ",\"deviceName\":" << JsonEscape(Utf8(item.DeviceName))
                   << ",\"left\":" << item.DesktopCoordinates.left
                   << ",\"top\":" << item.DesktopCoordinates.top
                   << ",\"right\":" << item.DesktopCoordinates.right
                   << ",\"bottom\":" << item.DesktopCoordinates.bottom
                   << ",\"attachedToDesktop\":" << (item.AttachedToDesktop ? "true" : "false")
                   << ",\"rotation\":" << JsonEscape(RotationName(item.Rotation)) << "}";
        }
        output << ']';
    }
    output << '}';
    return output.str();
}

std::string SelectionRequestJson(const Options& options) {
    std::ostringstream output;
    output << "{\"outputDeviceName\":"
           << (options.outputDeviceNameSpecified ? JsonEscape(Utf8(options.outputDeviceName.c_str())) : "null")
           << ",\"adapterIndex\":" << options.adapterIndex
           << ",\"outputIndex\":" << options.outputIndex
           << ",\"adapterVendorId\":" << (options.adapterVendorIdSpecified ? std::to_string(options.adapterVendorId) : "null")
           << ",\"adapterDeviceId\":" << (options.adapterDeviceIdSpecified ? std::to_string(options.adapterDeviceId) : "null")
           << ",\"adapterIndexSpecified\":" << (options.adapterIndexSpecified ? "true" : "false")
           << ",\"outputIndexSpecified\":" << (options.outputIndexSpecified ? "true" : "false")
           << ",\"adapterVendorIdSpecified\":" << (options.adapterVendorIdSpecified ? "true" : "false")
           << ",\"adapterDeviceIdSpecified\":" << (options.adapterDeviceIdSpecified ? "true" : "false")
           << ",\"allowIndexFallback\":" << (options.allowIndexFallback ? "true" : "false") << '}';
    return output.str();
}

bool SelectOutput(const Options& options, const std::vector<AdapterRecord>& records, SelectedOutput* selected,
                  std::string* errorStatus, std::string* errorReason) {
    if (!selected || !errorStatus || !errorReason) return false;
    std::vector<SelectedOutput> matches;
    for (const AdapterRecord& adapter : records) {
        for (size_t outputIndex = 0; outputIndex < adapter.outputs.size(); ++outputIndex) {
            if (!adapter.outputs[outputIndex].AttachedToDesktop) continue;
            if (!options.outputDeviceNameSpecified && !options.adapterVendorIdSpecified) continue;
            if (options.outputDeviceNameSpecified && !SameDeviceName(adapter.outputs[outputIndex].DeviceName, options.outputDeviceName)) continue;
            if (options.adapterVendorIdSpecified && (adapter.description.VendorId != options.adapterVendorId
                || adapter.description.DeviceId != options.adapterDeviceId)) continue;
            SelectedOutput item;
            item.adapterIndex = adapter.index;
            item.outputIndex = static_cast<UINT>(outputIndex);
            item.adapter = adapter.description;
            item.output = adapter.outputs[outputIndex];
            item.selectionBasis = options.outputDeviceNameSpecified
                ? (options.adapterVendorIdSpecified ? "device-name+adapter-ids" : "device-name")
                : "adapter-ids";
            matches.push_back(item);
        }
    }
    if (options.outputDeviceNameSpecified || options.adapterVendorIdSpecified) {
        if (matches.empty()) {
            *errorStatus = "selection-required";
            *errorReason = "requested output device name was not found; re-enumerate outputs and select an available identity";
            return false;
        }
        if (matches.size() > 1) {
            *errorStatus = "ambiguous-output";
            *errorReason = "requested output device name matched multiple adapter/output candidates";
            return false;
        }
        *selected = matches.front();
        return true;
    }
    if (!options.allowIndexFallback || !options.adapterIndexSpecified || !options.outputIndexSpecified) {
        *errorStatus = "selection-required";
        *errorReason = "provide --output-device-name or explicitly enable --allow-index-fallback with both indexes";
        return false;
    }
    for (const AdapterRecord& adapter : records) {
        if (adapter.index != options.adapterIndex || options.outputIndex >= adapter.outputs.size()) continue;
        if (!adapter.outputs[options.outputIndex].AttachedToDesktop) continue;
        selected->adapterIndex = adapter.index;
        selected->outputIndex = options.outputIndex;
        selected->adapter = adapter.description;
        selected->output = adapter.outputs[options.outputIndex];
        selected->selectionBasis = "index-fallback";
        return true;
    }
    *errorStatus = "selection-required";
    *errorReason = "requested adapter/output index was not found; re-enumerate outputs and select an available identity";
    return false;
}

std::string SelectionFailureJson(const Options& options, const std::vector<AdapterRecord>& records,
                                 const std::string& status, const std::string& reason) {
    std::ostringstream output;
    output << "{\"status\":" << JsonEscape(status)
           << ",\"route\":\"DXGI Desktop Duplication\",\"operation\":\"SelectOutput\""
           << ",\"reason\":" << JsonEscape(reason)
           << ",\"selectionBasis\":\"none\",\"selectionRequest\":" << SelectionRequestJson(options)
           << ",\"enumeratedAdapterCount\":" << records.size()
           << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}"
           ;
    return output.str();
}

std::string SelectionMetadataJson(const Options& options, const SelectedOutput& selected) {
    const RECT& coordinates = selected.output.DesktopCoordinates;
    std::ostringstream output;
    output << "\"selectionBasis\":" << JsonEscape(selected.selectionBasis)
           << ",\"selectionRequest\":" << SelectionRequestJson(options)
           << ",\"adapterIndex\":" << selected.adapterIndex
           << ",\"outputIndex\":" << selected.outputIndex
           << ",\"adapter\":{\"description\":" << JsonEscape(Utf8(selected.adapter.Description))
           << ",\"vendorId\":" << selected.adapter.VendorId
           << ",\"deviceId\":" << selected.adapter.DeviceId
           << ",\"subSysId\":" << selected.adapter.SubSysId
           << ",\"revision\":" << selected.adapter.Revision << "}"
           << ",\"output\":{\"deviceName\":" << JsonEscape(Utf8(selected.output.DeviceName))
           << ",\"left\":" << coordinates.left << ",\"top\":" << coordinates.top
           << ",\"right\":" << coordinates.right << ",\"bottom\":" << coordinates.bottom
           << ",\"attachedToDesktop\":" << (selected.output.AttachedToDesktop ? "true" : "false")
           << ",\"rotation\":" << JsonEscape(RotationName(selected.output.Rotation)) << '}';
    return output.str();
}

std::string SelectedOperationErrorJson(const char* status, const char* operation, HRESULT result,
                                       const Options& options, const SelectedOutput& selected,
                                       UINT acquireAttempts = 0, UINT64 waitedMs = 0,
                                       bool releaseFrameAttempted = false, HRESULT releaseFrameResult = S_OK) {
    std::ostringstream output;
    output << "{\"status\":" << JsonEscape(status)
           << ",\"route\":\"DXGI Desktop Duplication\",\"operation\":" << JsonEscape(operation)
           << ",\"hresult\":" << JsonEscape(HResult(result)) << ','
           << SelectionMetadataJson(options, selected)
           << ",\"acquireAttempts\":" << acquireAttempts << ",\"waitedMs\":" << waitedMs;
    if (releaseFrameAttempted) {
        output << ",\"releaseFrameHresult\":" << JsonEscape(HResult(releaseFrameResult))
               << ",\"releaseFrameSucceeded\":" << (SUCCEEDED(releaseFrameResult) ? "true" : "false");
    }
    output << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}";
    return output.str();
}

bool ParseUnsigned(const wchar_t* value, UINT* result) {
    if (!value || !*value || !result) return false;
    for (const wchar_t* character = value; *character; ++character) {
        if (*character < L'0' || *character > L'9') return false;
    }
    wchar_t* end = nullptr;
    const unsigned long parsed = wcstoul(value, &end, 10);
    if (*end != L'\0' || parsed > 0xFFFFFFFFUL) return false;
    *result = static_cast<UINT>(parsed);
    return true;
}

bool ParseOptions(int argc, wchar_t** argv, Options* options) {
    if (!options) return false;
    for (int index = 1; index < argc; ++index) {
        const std::wstring argument(argv[index]);
        if (argument == L"--self-check") {
            options->mode = Options::Mode::SelfCheck;
        } else if (argument == L"--list-outputs") {
            options->mode = Options::Mode::ListOutputs;
        } else if (argument == L"--window-geometry") {
            options->mode = Options::Mode::WindowGeometry;
        } else if (argument == L"--window-handle" && index + 1 < argc) {
            const std::wstring value(argv[++index]);
            if (value.empty() || value.find_first_not_of(L"0123456789") != std::wstring::npos) return false;
            uintptr_t parsed = 0;
            for (wchar_t character : value) {
                const uintptr_t digit = static_cast<uintptr_t>(character - L'0');
                if (parsed > ((std::numeric_limits<uintptr_t>::max)() - digit) / 10) return false;
                parsed = parsed * 10 + digit;
            }
            if (!parsed) return false;
            options->windowHandle = parsed;
        } else if (argument == L"--window-process-id" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->windowProcessId) || !options->windowProcessId) return false;
        } else if (argument == L"--capability") {
            options->mode = Options::Mode::Capability;
        } else if (argument == L"--capture") {
            options->mode = Options::Mode::Capture;
        } else if (argument == L"--adapter-index" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->adapterIndex)) return false;
            options->adapterIndexSpecified = true;
        } else if (argument == L"--output-index" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->outputIndex)) return false;
            options->outputIndexSpecified = true;
        } else if (argument == L"--adapter-vendor-id" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->adapterVendorId)) return false;
            options->adapterVendorIdSpecified = true;
        } else if (argument == L"--adapter-device-id" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->adapterDeviceId)) return false;
            options->adapterDeviceIdSpecified = true;
        } else if (argument == L"--allow-index-fallback") {
            options->allowIndexFallback = true;
        } else if (argument == L"--output-device-name" && index + 1 < argc) {
            options->outputDeviceName = argv[++index];
            options->outputDeviceNameSpecified = !options->outputDeviceName.empty();
            if (!options->outputDeviceNameSpecified) return false;
        } else if (argument == L"--timeout-ms" && index + 1 < argc) {
            if (!ParseUnsigned(argv[++index], &options->timeoutMs) || options->timeoutMs > 30000) return false;
        } else if (argument == L"--readback-meta") {
            options->readbackMeta = true;
        } else if (argument == L"--compare-fixture") {
            options->fixtureComparison = true;
        } else if (argument == L"--fixture-pattern" && index + 1 < argc) {
            const std::wstring pattern = argv[++index];
            if (pattern == L"complex") options->fixturePattern = Options::FixturePattern::Complex;
            else if (pattern == L"gradient") options->fixturePattern = Options::FixturePattern::Gradient;
            else if (pattern == L"flat-gray") options->fixturePattern = Options::FixturePattern::FlatGray;
            else if (pattern == L"flat-red") options->fixturePattern = Options::FixturePattern::FlatRed;
            else if (pattern == L"flat-green") options->fixturePattern = Options::FixturePattern::FlatGreen;
            else if (pattern == L"flat-blue") options->fixturePattern = Options::FixturePattern::FlatBlue;
            else return false;
        } else if (argument == L"--diagnose-fixture-offsets") {
            options->diagnoseFixtureOffsets = true;
        } else if (argument == L"--region" && index + 4 < argc) {
            if (!ParseUnsigned(argv[++index], &options->regionX)
                || !ParseUnsigned(argv[++index], &options->regionY)
                || !ParseUnsigned(argv[++index], &options->regionWidth)
                || !ParseUnsigned(argv[++index], &options->regionHeight)
                || options->regionWidth == 0 || options->regionHeight == 0) return false;
            options->regionSpecified = true;
        } else if (argument == L"--fixture-offset" && index + 2 < argc) {
            if (!ParseUnsigned(argv[++index], &options->fixtureOffsetX)
                || !ParseUnsigned(argv[++index], &options->fixtureOffsetY)) return false;
        } else if (argument == L"--fixture-size" && index + 2 < argc) {
            if (!ParseUnsigned(argv[++index], &options->fixtureWidth)
                || !ParseUnsigned(argv[++index], &options->fixtureHeight)
                || options->fixtureWidth == 0 || options->fixtureHeight == 0) return false;
        } else {
            return false;
        }
    }
    if (options->adapterVendorIdSpecified != options->adapterDeviceIdSpecified) return false;
    if (options->mode == Options::Mode::WindowGeometry && (!options->windowHandle || !options->windowProcessId)) return false;
    return true;
}

std::string FormatName(DXGI_FORMAT format) {
    if (format == DXGI_FORMAT_B8G8R8A8_UNORM) return "DXGI_FORMAT_B8G8R8A8_UNORM";
    if (format == DXGI_FORMAT_R8G8B8A8_UNORM) return "DXGI_FORMAT_R8G8B8A8_UNORM";
    std::ostringstream output;
    output << "DXGI_FORMAT_" << static_cast<unsigned>(format);
    return output.str();
}

struct PixelAggregate {
    uint64_t pixels = 0;
    uint64_t sumR = 0;
    uint64_t sumG = 0;
    uint64_t sumB = 0;
    uint64_t sumA = 0;
    uint64_t nonOpaque = 0;
    uint8_t minR = 255;
    uint8_t minG = 255;
    uint8_t minB = 255;
    uint8_t minA = 255;
    uint8_t maxR = 0;
    uint8_t maxG = 0;
    uint8_t maxB = 0;
    uint8_t maxA = 0;
    uint64_t hash = 14695981039346656037ULL;

    void Add(uint8_t b, uint8_t g, uint8_t r, uint8_t a) {
        ++pixels;
        sumR += r;
        sumG += g;
        sumB += b;
        sumA += a;
        if (a != 255) ++nonOpaque;
        minR = minR < r ? minR : r;
        minG = minG < g ? minG : g;
        minB = minB < b ? minB : b;
        minA = minA < a ? minA : a;
        maxR = maxR > r ? maxR : r;
        maxG = maxG > g ? maxG : g;
        maxB = maxB > b ? maxB : b;
        maxA = maxA > a ? maxA : a;
        for (const uint8_t channel : { r, g, b, a }) {
            hash ^= channel;
            hash *= 1099511628211ULL;
        }
    }
};

struct FixtureRgb {
    uint8_t r;
    uint8_t g;
    uint8_t b;
    uint8_t a;
};

FixtureRgb FixturePixel(int x, int y, Options::FixturePattern pattern = Options::FixturePattern::Complex) {
    if (pattern == Options::FixturePattern::FlatGray) return {128, 128, 128, 255};
    if (pattern == Options::FixturePattern::FlatRed) return {255, 0, 0, 255};
    if (pattern == Options::FixturePattern::FlatGreen) return {0, 255, 0, 255};
    if (pattern == Options::FixturePattern::FlatBlue) return {0, 0, 255, 255};
    int r = (x * 251 + y * 17 + 23) % 256;
    int g = (x * 13 + y * 241 + 47) % 256;
    int b = (x * 67 + y * 29 + 71) % 256;
    if (pattern == Options::FixturePattern::Gradient) return {static_cast<uint8_t>(r), static_cast<uint8_t>(g), static_cast<uint8_t>(b), 255};
    if (x < 256 && y < 134) {
        const int shade = (x * 3 + y * 5) % 34;
        r = shade;
        g = (shade + 3) % 37;
        b = (shade + 7) % 41;
    }
    if (x % 17 == 0 || y % 19 == 0) {
        r = 239;
        g = 243;
        b = 247;
    }
    if (y >= 218 && y < 274) {
        if (x >= 32 && x < 72) { r = 255; g = 0; b = 0; }
        if (x >= 92 && x < 132) { r = 0; g = 255; b = 0; }
        if (x >= 152 && x < 192) { r = 0; g = 0; b = 255; }
        if (x >= 212 && x < 252) { r = 17; g = 91; b = 203; }
    }
    return { static_cast<uint8_t>(r), static_cast<uint8_t>(g), static_cast<uint8_t>(b), 255 };
}

bool IsFixtureMarkerPixel(int x, int y) {
    return x >= 8 && x < 72 && y >= 8 && y < 24;
}

bool MapDisplayToSource(UINT displayX, UINT displayY, UINT displayWidth, UINT displayHeight,
                        UINT sourceWidth, UINT sourceHeight, DXGI_MODE_ROTATION rotation,
                        UINT* sourceX, UINT* sourceY) {
    if (!sourceX || !sourceY || displayX >= displayWidth || displayY >= displayHeight) return false;
    UINT x = 0;
    UINT y = 0;
    switch (rotation) {
    case DXGI_MODE_ROTATION_IDENTITY:
    case DXGI_MODE_ROTATION_UNSPECIFIED:
        x = displayX;
        y = displayY;
        break;
    case DXGI_MODE_ROTATION_ROTATE90:
        x = displayY;
        y = sourceHeight - 1 - displayX;
        break;
    case DXGI_MODE_ROTATION_ROTATE180:
        x = sourceWidth - 1 - displayX;
        y = sourceHeight - 1 - displayY;
        break;
    case DXGI_MODE_ROTATION_ROTATE270:
        x = sourceWidth - 1 - displayY;
        y = displayX;
        break;
    default:
        return false;
    }
    if (x >= sourceWidth || y >= sourceHeight) return false;
    *sourceX = x;
    *sourceY = y;
    return true;
}

bool PointerInsideRegion(const DXGI_OUTDUPL_POINTER_POSITION& pointer, const DXGI_OUTPUT_DESC& output,
                         UINT regionX, UINT regionY, UINT regionWidth, UINT regionHeight) {
    if (pointer.Visible == FALSE || regionWidth == 0 || regionHeight == 0) return false;
    const int localX = pointer.Position.x - output.DesktopCoordinates.left;
    const int localY = pointer.Position.y - output.DesktopCoordinates.top;
    return localX >= static_cast<int>(regionX) && localY >= static_cast<int>(regionY)
        && localX < static_cast<int>(regionX + regionWidth)
        && localY < static_cast<int>(regionY + regionHeight);
}

struct FixtureDiff {
    uint64_t comparedPixels = 0;
    uint64_t skippedPixels = 0;
    uint64_t mismatchPixels = 0;
    uint64_t expectedOutOfBoundsPixels = 0;
    uint64_t channelR = 0;
    uint64_t channelG = 0;
    uint64_t channelB = 0;
    uint64_t channelA = 0;
    uint64_t sumAbsDiff = 0;
    uint8_t maxChannelDiff = 0;
    uint64_t diffBuckets[9] = {};
    int mismatchMinX = (std::numeric_limits<int>::max)();
    int mismatchMinY = (std::numeric_limits<int>::max)();
    int mismatchMaxX = -1;
    int mismatchMaxY = -1;
    uint64_t mismatchEdgePixels = 0;
    std::vector<uint64_t> mismatchRows;
    std::vector<uint64_t> mismatchColumns;

    void Configure(UINT width, UINT height) {
        mismatchRows.assign(height, 0);
        mismatchColumns.assign(width, 0);
    }

    void Add(const uint8_t actualR, const uint8_t actualG, const uint8_t actualB, const uint8_t actualA,
             const FixtureRgb& expected, int x, int y) {
        ++comparedPixels;
        const uint8_t deltas[4] = {
            static_cast<uint8_t>(actualR > expected.r ? actualR - expected.r : expected.r - actualR),
            static_cast<uint8_t>(actualG > expected.g ? actualG - expected.g : expected.g - actualG),
            static_cast<uint8_t>(actualB > expected.b ? actualB - expected.b : expected.b - actualB),
            static_cast<uint8_t>(actualA > expected.a ? actualA - expected.a : expected.a - actualA),
        };
        const uint8_t pixelMax = (std::max)(deltas[0], (std::max)(deltas[1], (std::max)(deltas[2], deltas[3])));
        if (pixelMax != 0) {
            ++mismatchPixels;
            mismatchMinX = (std::min)(mismatchMinX, x);
            mismatchMinY = (std::min)(mismatchMinY, y);
            mismatchMaxX = (std::max)(mismatchMaxX, x);
            mismatchMaxY = (std::max)(mismatchMaxY, y);
            if (x == 0 || y == 0 || x + 1 == static_cast<int>(mismatchColumns.size())
                || y + 1 == static_cast<int>(mismatchRows.size())) ++mismatchEdgePixels;
            if (y >= 0 && y < static_cast<int>(mismatchRows.size())) ++mismatchRows[static_cast<size_t>(y)];
            if (x >= 0 && x < static_cast<int>(mismatchColumns.size())) ++mismatchColumns[static_cast<size_t>(x)];
        }
        if (deltas[0] != 0) ++channelR;
        if (deltas[1] != 0) ++channelG;
        if (deltas[2] != 0) ++channelB;
        if (deltas[3] != 0) ++channelA;
        for (const uint8_t delta : deltas) {
            sumAbsDiff += delta;
            maxChannelDiff = (std::max)(maxChannelDiff, delta);
        }
        size_t bucket = 0;
        if (pixelMax >= 1) bucket = 1;
        if (pixelMax >= 2) bucket = 2;
        if (pixelMax >= 4) bucket = 3;
        if (pixelMax >= 8) bucket = 4;
        if (pixelMax >= 16) bucket = 5;
        if (pixelMax >= 32) bucket = 6;
        if (pixelMax >= 64) bucket = 7;
        if (pixelMax >= 128) bucket = 8;
        ++diffBuckets[bucket];
    }

    std::string TopCountsJson(const std::vector<uint64_t>& counts) const {
        std::vector<std::pair<uint64_t, size_t>> ranked;
        for (size_t index = 0; index < counts.size(); ++index) {
            if (counts[index] != 0) ranked.emplace_back(counts[index], index);
        }
        std::sort(ranked.begin(), ranked.end(), [](const auto& left, const auto& right) {
            if (left.first != right.first) return left.first > right.first;
            return left.second < right.second;
        });
        if (ranked.size() > 8) ranked.resize(8);
        std::ostringstream output;
        output << '[';
        for (size_t index = 0; index < ranked.size(); ++index) {
            if (index != 0) output << ',';
            output << "{\"index\":" << ranked[index].second << ",\"count\":" << ranked[index].first << '}';
        }
        output << ']';
        return output.str();
    }
};

struct FixtureOffsetDiagnostic {
    int dx = 0;
    int dy = 0;
    FixtureDiff diff;
};

bool SelectionSelfCheck() {
    AdapterRecord adapter;
    adapter.index = 4;
    adapter.description.VendorId = 123;
    adapter.description.DeviceId = 456;
    DXGI_OUTPUT_DESC left{};
    wcscpy_s(left.DeviceName, L"\\\\.\\DISPLAY_LEFT");
    left.DesktopCoordinates = { -2563, -120, -3, 1320 };
    left.AttachedToDesktop = TRUE;
    left.Rotation = DXGI_MODE_ROTATION_IDENTITY;
    DXGI_OUTPUT_DESC right = left;
    wcscpy_s(right.DeviceName, L"\\\\.\\DISPLAY_RIGHT");
    right.DesktopCoordinates = { 0, 0, 2560, 1440 };
    adapter.outputs = { right, left };
    std::vector<AdapterRecord> records{ adapter };
    SelectedOutput selected;
    std::string status, reason;
    auto select = [&](const Options& options) { return SelectOutput(options, records, &selected, &status, &reason); };
    Options options;
    if (select(options) || status != "selection-required") return false;
    options.outputDeviceNameSpecified = true;
    options.outputDeviceName = left.DeviceName;
    if (!select(options) || selected.outputIndex != 1 || selected.output.DesktopCoordinates.left != -2563) return false;
    std::swap(records[0].outputs[0], records[0].outputs[1]);
    records[0].index = 7;
    if (!select(options) || selected.adapterIndex != 7 || selected.outputIndex != 0) return false;
    options.outputDeviceName = L"missing";
    if (select(options) || status != "selection-required") return false;
    options.outputDeviceName = left.DeviceName;
    AdapterRecord duplicate = records[0];
    duplicate.index = 8;
    records.push_back(duplicate);
    if (select(options) || status != "ambiguous-output") return false;
    options.outputDeviceNameSpecified = false;
    options.adapterVendorIdSpecified = options.adapterDeviceIdSpecified = true;
    options.adapterVendorId = 123; options.adapterDeviceId = 456;
    if (select(options) || status != "ambiguous-output") return false;
    records.resize(1);
    if (select(options) || status != "ambiguous-output") return false;
    options = Options{};
    options.allowIndexFallback = true;
    options.adapterIndexSpecified = true; options.adapterIndex = 7;
    if (select(options) || status != "selection-required") return false;
    options.outputIndexSpecified = true; options.outputIndex = 0;
    if (!select(options) || std::string(selected.selectionBasis) != "index-fallback") return false;
    records[0].outputs[0].AttachedToDesktop = FALSE;
    if (select(options) || status != "selection-required") return false;
    options = Options{};
    options.outputDeviceNameSpecified = true; options.outputDeviceName = left.DeviceName;
    if (select(options) || status != "selection-required") return false;
    return true;
}

std::string SelfCheck() {
    const FixtureRgb expected = FixturePixel(112, 72);
    FixtureDiff negative;
    negative.Configure(1, 1);
    negative.Add(static_cast<uint8_t>(expected.r + 1), expected.g, expected.b, expected.a, expected, 0, 0);
    PixelAggregate hashProbe;
    hashProbe.Add(3, 2, 1, 4);
    std::ostringstream hashProbeValue;
    hashProbeValue << std::hex << std::uppercase << hashProbe.hash;
    const bool fixtureFormula = expected.r == 16 && expected.g == 19 && expected.b == 23 && expected.a == 255;
    const bool negativeControl = negative.mismatchPixels == 1 && negative.channelR == 1 && negative.channelG == 0 && negative.channelB == 0 && negative.channelA == 0;
    const bool standardFnv1aBasis = hashProbeValue.str() == "BE7A5E775165785D";
    const bool markerMask = IsFixtureMarkerPixel(8, 8) && IsFixtureMarkerPixel(71, 23)
        && !IsFixtureMarkerPixel(7, 8) && !IsFixtureMarkerPixel(72, 23)
        && !IsFixtureMarkerPixel(8, 24);
    const bool selectionTopology = SelectionSelfCheck();
    DXGI_OUTPUT_DESC pointerOutput{};
    pointerOutput.DesktopCoordinates = { -2560, 100, 0, 1540 };
    DXGI_OUTDUPL_POINTER_POSITION pointerInside{};
    pointerInside.Visible = TRUE;
    pointerInside.Position = { -2550, 110 };
    DXGI_OUTDUPL_POINTER_POSITION pointerOutside = pointerInside;
    pointerOutside.Position = { -2450, 110 };
    DXGI_OUTDUPL_POINTER_POSITION pointerHidden = pointerInside;
    pointerHidden.Visible = FALSE;
    const bool pointerRegion = PointerInsideRegion(pointerInside, pointerOutput, 0, 0, 100, 100)
        && !PointerInsideRegion(pointerOutside, pointerOutput, 0, 0, 100, 100)
        && !PointerInsideRegion(pointerHidden, pointerOutput, 0, 0, 100, 100);
    const bool passed = fixtureFormula && negativeControl && standardFnv1aBasis && markerMask && selectionTopology && pointerRegion;
    return std::string("{\"status\":\"") + (passed ? "ok" : "failed")
        + "\",\"selfCheck\":true,\"tests\":{\"comInitializationSkipped\":true,\"fixtureFormula\":"
        + (fixtureFormula ? "true" : "false") + ",\"fixtureNegativeControl\":" + (negativeControl ? "true" : "false")
        + ",\"standardFnv1aBasis\":" + (standardFnv1aBasis ? "true" : "false")
        + ",\"fixtureMarkerMask\":" + (markerMask ? "true" : "false")
        + ",\"pointerRegion\":" + (pointerRegion ? "true" : "false")
        + ",\"selectionTopology\":" + (selectionTopology ? "true" : "false") + "},\"pixelsPersisted\":false}";
}

std::string FrameResult(
    IDXGIOutputDuplication* duplication,
    ID3D11Device* device,
    ID3D11DeviceContext* context,
    IDXGIResource* resource,
    const DXGI_OUTDUPL_FRAME_INFO& frameInfo,
    const DXGI_OUTPUT_DESC& outputDescription,
    const Options& options,
    const SelectedOutput& selected,
    UINT acquireAttempts,
    UINT64 waitedMs
) {
    const bool pointerVisible = frameInfo.PointerPosition.Visible != FALSE;
    auto releaseFrame = [&]() { return duplication->ReleaseFrame(); };
    if (frameInfo.AccumulatedFrames == 0) {
        const HRESULT releaseResult = releaseFrame();
        if (FAILED(releaseResult)) {
            return SelectedOperationErrorJson("error", "ReleaseFrame", releaseResult, options, selected);
        }
        std::ostringstream result;
        result << "{\"status\":\"no-new-frame\",\"route\":\"DXGI Desktop Duplication\",\"operation\":\"AcquireNextFrame\""
               << ',' << SelectionMetadataJson(options, selected)
               << ",\"hresult\":\"0x00000000\",\"readbackRequested\":" << (options.readbackMeta ? "true" : "false")
               << ",\"accumulatedFrames\":0"
               << ",\"acquireAttempts\":" << acquireAttempts << ",\"waitedMs\":" << waitedMs
               << ",\"readbackInconclusive\":true,\"nativeReadbackAttempted\":false"
               << ",\"pixelsPersisted\":false,\"acceptancePassed\":false"
               << ",\"pointer\":{\"visible\":" << (pointerVisible ? "true" : "false")
               << ",\"x\":" << frameInfo.PointerPosition.Position.x
               << ",\"y\":" << frameInfo.PointerPosition.Position.y
               << ",\"shapeBufferSize\":" << frameInfo.PointerShapeBufferSize << "}"
               << ",\"pointerCompositedByHelper\":false,\"cursorExcluded\":false,\"cursorExclusionStatus\":\"not-composited-by-helper; pixel exclusion unverified\"}";
        return result.str();
    }
    if (!options.readbackMeta) {
        const HRESULT releaseResult = releaseFrame();
        if (FAILED(releaseResult)) {
            return SelectedOperationErrorJson("error", "ReleaseFrame", releaseResult, options, selected);
        }
        std::ostringstream result;
        result << "{\"status\":\"frame-acquired\",\"route\":\"DXGI Desktop Duplication\",\"operation\":\"AcquireNextFrame\""
               << ',' << SelectionMetadataJson(options, selected)
               << ",\"hresult\":\"0x00000000\",\"readbackRequested\":false"
               << ",\"accumulatedFrames\":" << frameInfo.AccumulatedFrames
               << ",\"acquireAttempts\":" << acquireAttempts << ",\"waitedMs\":" << waitedMs
               << ",\"lastPresentTime\":" << frameInfo.LastPresentTime.QuadPart
               << ",\"totalMetadataBufferSize\":" << frameInfo.TotalMetadataBufferSize
               << ",\"pointer\":{\"visible\":" << (pointerVisible ? "true" : "false")
               << ",\"x\":" << frameInfo.PointerPosition.Position.x
               << ",\"y\":" << frameInfo.PointerPosition.Position.y
               << ",\"shapeBufferSize\":" << frameInfo.PointerShapeBufferSize << "}"
               << ",\"cursorPolicy\":\"pointer metadata is not composited by this helper\""
               << ",\"pointerCompositedByHelper\":false,\"cursorExcluded\":false,\"cursorExclusionStatus\":\"not-composited-by-helper; pixel exclusion unverified\""
               << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}";
        return result.str();
    }

    ComPtr<ID3D11Texture2D> frameTexture;
    HRESULT hr = resource->QueryInterface(IID_PPV_ARGS(frameTexture.put()));
    if (FAILED(hr)) {
        const HRESULT releaseResult = releaseFrame();
        return SelectedOperationErrorJson("error", "QueryFrameTexture", hr, options, selected);
    }
    D3D11_TEXTURE2D_DESC textureDescription{};
    frameTexture->GetDesc(&textureDescription);
    D3D11_TEXTURE2D_DESC stagingDescription = textureDescription;
    stagingDescription.Usage = D3D11_USAGE_STAGING;
    stagingDescription.BindFlags = 0;
    stagingDescription.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    stagingDescription.MiscFlags = 0;
    ComPtr<ID3D11Texture2D> stagingTexture;
    hr = device->CreateTexture2D(&stagingDescription, nullptr, stagingTexture.put());
    if (FAILED(hr)) {
        const HRESULT releaseResult = releaseFrame();
        return SelectedOperationErrorJson("error", "CreateStagingTexture", hr, options, selected);
    }
    context->CopyResource(stagingTexture.get(), frameTexture.get());
    context->Flush();
    const HRESULT releaseResult = releaseFrame();
    if (FAILED(releaseResult)) {
        return SelectedOperationErrorJson("error", "ReleaseFrame", releaseResult, options, selected);
    }

    D3D11_MAPPED_SUBRESOURCE mapped{};
    hr = context->Map(stagingTexture.get(), 0, D3D11_MAP_READ, 0, &mapped);
    if (FAILED(hr)) return SelectedOperationErrorJson("error", "MapStagingTexture", hr, options, selected);

    const UINT displayWidth = static_cast<UINT>(outputDescription.DesktopCoordinates.right - outputDescription.DesktopCoordinates.left);
    const UINT displayHeight = static_cast<UINT>(outputDescription.DesktopCoordinates.bottom - outputDescription.DesktopCoordinates.top);
    const bool rotationSwapsAxes = outputDescription.Rotation == DXGI_MODE_ROTATION_ROTATE90 || outputDescription.Rotation == DXGI_MODE_ROTATION_ROTATE270;
    const UINT expectedWidth = rotationSwapsAxes ? displayHeight : displayWidth;
    const UINT expectedHeight = rotationSwapsAxes ? displayWidth : displayHeight;
    const bool physicalSizeVerified = textureDescription.Width == expectedWidth && textureDescription.Height == expectedHeight;
    const bool rowPitchVerified = mapped.RowPitch >= textureDescription.Width * 4;
    const bool rawFormatVerified = textureDescription.Format == DXGI_FORMAT_B8G8R8A8_UNORM || textureDescription.Format == DXGI_FORMAT_R8G8B8A8_UNORM;
    const UINT physicalDisplayWidth = rotationSwapsAxes ? textureDescription.Height : textureDescription.Width;
    const UINT physicalDisplayHeight = rotationSwapsAxes ? textureDescription.Width : textureDescription.Height;
    const UINT regionX = options.regionSpecified ? options.regionX : 0;
    const UINT regionY = options.regionSpecified ? options.regionY : 0;
    const UINT regionWidth = options.regionSpecified ? options.regionWidth : physicalDisplayWidth;
    const UINT regionHeight = options.regionSpecified ? options.regionHeight : physicalDisplayHeight;
    if (regionWidth == 0 || regionHeight == 0 || regionX > physicalDisplayWidth || regionY > physicalDisplayHeight
        || regionWidth > physicalDisplayWidth - regionX || regionHeight > physicalDisplayHeight - regionY) {
        context->Unmap(stagingTexture.get(), 0);
        return SelectedOperationErrorJson("error", "RegionOutOfBounds", E_INVALIDARG, options, selected);
    }
    const bool pointerInsideRegion = PointerInsideRegion(frameInfo.PointerPosition, outputDescription,
                                                         regionX, regionY, regionWidth, regionHeight);
    PixelAggregate aggregate;
    FixtureDiff fixtureDiff;
    std::vector<FixtureOffsetDiagnostic> fixtureOffsetDiagnostics;
    if (options.fixtureComparison) fixtureDiff.Configure(options.fixtureWidth, options.fixtureHeight);
    if (options.fixtureComparison && options.diagnoseFixtureOffsets) {
        for (int dy = -1; dy <= 1; ++dy) {
            for (int dx = -1; dx <= 1; ++dx) {
                FixtureOffsetDiagnostic diagnostic;
                diagnostic.dx = dx;
                diagnostic.dy = dy;
                diagnostic.diff.Configure(options.fixtureWidth, options.fixtureHeight);
                fixtureOffsetDiagnostics.push_back(std::move(diagnostic));
            }
        }
    }
    if (rowPitchVerified && rawFormatVerified) {
        for (UINT displayY = regionY; displayY < regionY + regionHeight; ++displayY) {
            for (UINT displayX = regionX; displayX < regionX + regionWidth; ++displayX) {
                UINT sourceX = 0;
                UINT sourceY = 0;
                if (!MapDisplayToSource(displayX, displayY, physicalDisplayWidth, physicalDisplayHeight,
                                        textureDescription.Width, textureDescription.Height, outputDescription.Rotation,
                                        &sourceX, &sourceY)) {
                    ++fixtureDiff.expectedOutOfBoundsPixels;
                    continue;
                }
                const BYTE* row = static_cast<const BYTE*>(mapped.pData) + static_cast<size_t>(sourceY) * mapped.RowPitch;
                const BYTE* pixel = row + static_cast<size_t>(sourceX) * 4;
                uint8_t actualR = 0;
                uint8_t actualG = 0;
                uint8_t actualB = 0;
                uint8_t actualA = pixel[3];
                if (textureDescription.Format == DXGI_FORMAT_R8G8B8A8_UNORM) {
                    actualR = pixel[0];
                    actualG = pixel[1];
                    actualB = pixel[2];
                } else {
                    actualR = pixel[2];
                    actualG = pixel[1];
                    actualB = pixel[0];
                }
                aggregate.Add(actualB, actualG, actualR, actualA);
                if (options.fixtureComparison) {
                    const int fixtureX = static_cast<int>(displayX) - static_cast<int>(options.fixtureOffsetX);
                    const int fixtureY = static_cast<int>(displayY) - static_cast<int>(options.fixtureOffsetY);
                    if (fixtureX < 0 || fixtureY < 0 || fixtureX >= static_cast<int>(options.fixtureWidth) || fixtureY >= static_cast<int>(options.fixtureHeight)) {
                        ++fixtureDiff.expectedOutOfBoundsPixels;
                    } else if (IsFixtureMarkerPixel(fixtureX, fixtureY)) {
                        ++fixtureDiff.skippedPixels;
                    } else {
                        fixtureDiff.Add(actualR, actualG, actualB, actualA, FixturePixel(fixtureX, fixtureY, options.fixturePattern), fixtureX, fixtureY);
                    }
                    for (FixtureOffsetDiagnostic& diagnostic : fixtureOffsetDiagnostics) {
                        const int candidateOffsetX = static_cast<int>(options.fixtureOffsetX) + diagnostic.dx;
                        const int candidateOffsetY = static_cast<int>(options.fixtureOffsetY) + diagnostic.dy;
                        const int candidateX = static_cast<int>(displayX) - candidateOffsetX;
                        const int candidateY = static_cast<int>(displayY) - candidateOffsetY;
                        if (candidateX < 0 || candidateY < 0
                            || candidateX >= static_cast<int>(options.fixtureWidth)
                            || candidateY >= static_cast<int>(options.fixtureHeight)) {
                            ++diagnostic.diff.expectedOutOfBoundsPixels;
                        } else if (IsFixtureMarkerPixel(candidateX, candidateY)) {
                            ++diagnostic.diff.skippedPixels;
                        } else {
                            diagnostic.diff.Add(actualR, actualG, actualB, actualA,
                                                FixturePixel(candidateX, candidateY, options.fixturePattern), candidateX, candidateY);
                        }
                    }
                }
            }
        }
    }
    context->Unmap(stagingTexture.get(), 0);

    std::ostringstream hash;
    hash << "0x" << std::hex << std::uppercase << aggregate.hash;
    const uint64_t requestedPixels = static_cast<uint64_t>(regionWidth) * static_cast<uint64_t>(regionHeight);
    const uint64_t expectedComparedPixels = requestedPixels - fixtureDiff.skippedPixels;
    const bool fixturePassed = options.fixtureComparison
        && rawFormatVerified
        && rowPitchVerified
        && physicalSizeVerified
        && fixtureDiff.comparedPixels > 0
        && fixtureDiff.comparedPixels == expectedComparedPixels
        && fixtureDiff.expectedOutOfBoundsPixels == 0
        && !pointerInsideRegion
        && fixtureDiff.mismatchPixels == 0;
    std::ostringstream result;
    result << "{\"status\":\"readback-complete\",\"route\":\"DXGI Desktop Duplication\",\"operation\":\"MapStagingTexture\""
           << ',' << SelectionMetadataJson(options, selected)
           << ",\"hresult\":\"0x00000000\",\"readbackRequested\":true,\"nativeReadbackAttempted\":true"
           << ",\"rawFormat\":" << JsonEscape(FormatName(textureDescription.Format))
           << ",\"rawFormatVerified\":" << (rawFormatVerified ? "true" : "false")
           << ",\"textureWidth\":" << textureDescription.Width << ",\"textureHeight\":" << textureDescription.Height
           << ",\"rowPitch\":" << mapped.RowPitch << ",\"rowPitchVerified\":" << (rowPitchVerified ? "true" : "false")
           << ",\"physicalSizeVerified\":" << (physicalSizeVerified ? "true" : "false")
           << ",\"physicalSize\":{\"desktopCoordinatesWidth\":" << displayWidth << ",\"desktopCoordinatesHeight\":" << displayHeight
           << ",\"textureWidth\":" << textureDescription.Width << ",\"textureHeight\":" << textureDescription.Height
           << ",\"coordinateSpace\":\"desktop-coordinates/DIP-sensitive\"}"
           << ",\"region\":{\"x\":" << regionX << ",\"y\":" << regionY << ",\"width\":" << regionWidth << ",\"height\":" << regionHeight
           << ",\"coordinateSpace\":\"texture-physical-local\"}"
           << ",\"physicalOffset\":{\"fixtureX\":" << options.fixtureOffsetX << ",\"fixtureY\":" << options.fixtureOffsetY
           << ",\"coordinateSpace\":\"texture-physical-local\",\"dpiMapping\":\"caller-supplied; DesktopCoordinates remain DIP-sensitive\"}"
           << ",\"rotation\":" << JsonEscape(RotationName(outputDescription.Rotation))
           << ",\"alpha\":{\"min\":" << static_cast<unsigned>(aggregate.minA)
           << ",\"max\":" << static_cast<unsigned>(aggregate.maxA)
           << ",\"nonOpaquePixels\":" << aggregate.nonOpaque
           << ",\"observedOpaque\":" << (aggregate.pixels > 0 && aggregate.nonOpaque == 0 ? "true" : "false") << "}"
           << ",\"alphaVerified\":" << (aggregate.pixels > 0 ? "true" : "false")
           << ",\"aggregationScope\":\"" << (options.regionSpecified ? "requested-region" : "full-staging-texture")
           << "; aggregate only, raw pixel bytes are not persisted\""
           << ",\"pixelAggregate\":{\"pixels\":" << aggregate.pixels
           << ",\"sumR\":" << aggregate.sumR << ",\"sumG\":" << aggregate.sumG << ",\"sumB\":" << aggregate.sumB << ",\"sumA\":" << aggregate.sumA
           << ",\"minR\":" << static_cast<unsigned>(aggregate.minR) << ",\"minG\":" << static_cast<unsigned>(aggregate.minG)
           << ",\"minB\":" << static_cast<unsigned>(aggregate.minB) << ",\"minA\":" << static_cast<unsigned>(aggregate.minA)
           << ",\"maxR\":" << static_cast<unsigned>(aggregate.maxR) << ",\"maxG\":" << static_cast<unsigned>(aggregate.maxG)
           << ",\"maxB\":" << static_cast<unsigned>(aggregate.maxB) << ",\"maxA\":" << static_cast<unsigned>(aggregate.maxA)
           << ",\"fnv1a64\":" << JsonEscape(hash.str()) << "}"
           << ",\"fixtureComparison\":";
    if (!options.fixtureComparison) {
        result << "null";
    } else {
        const double meanAbsDiff = fixtureDiff.comparedPixels == 0 ? 0.0
            : static_cast<double>(fixtureDiff.sumAbsDiff) / static_cast<double>(fixtureDiff.comparedPixels * 4);
        result << "{\"fixture\":\"complex-sdr-gradient-dark-fine-lines-rgb-patches\",\"fixtureSize\":{\"width\":" << options.fixtureWidth << ",\"height\":" << options.fixtureHeight << "}"
               << ",\"fixtureOffset\":{\"x\":" << options.fixtureOffsetX << ",\"y\":" << options.fixtureOffsetY << "}"
               << ",\"pointerInsideRegion\":" << (pointerInsideRegion ? "true" : "false")
               << ",\"comparedPixels\":" << fixtureDiff.comparedPixels
               << ",\"skippedPixels\":" << fixtureDiff.skippedPixels
               << ",\"expectedOutOfBoundsPixels\":" << fixtureDiff.expectedOutOfBoundsPixels
               << ",\"mismatchPixels\":" << fixtureDiff.mismatchPixels
               << ",\"channelMismatches\":{\"R\":" << fixtureDiff.channelR << ",\"G\":" << fixtureDiff.channelG
               << ",\"B\":" << fixtureDiff.channelB << ",\"A\":" << fixtureDiff.channelA << "}"
               << ",\"maxChannelDiff\":" << static_cast<unsigned>(fixtureDiff.maxChannelDiff)
               << ",\"meanAbsDiff\":" << meanAbsDiff
               << ",\"diffHistogram\":[";
        for (size_t index = 0; index < 9; ++index) {
            if (index != 0) result << ',';
            result << fixtureDiff.diffBuckets[index];
        }
        result << "],\"mismatchBoundingBox\":";
        if (fixtureDiff.mismatchPixels == 0) {
            result << "null";
        } else {
            result << "{\"x\":" << fixtureDiff.mismatchMinX << ",\"y\":" << fixtureDiff.mismatchMinY
                   << ",\"width\":" << (fixtureDiff.mismatchMaxX - fixtureDiff.mismatchMinX + 1)
                   << ",\"height\":" << (fixtureDiff.mismatchMaxY - fixtureDiff.mismatchMinY + 1) << '}';
        }
        result << ",\"mismatchEdgePixels\":" << fixtureDiff.mismatchEdgePixels
               << ",\"mismatchRowsTop\":" << fixtureDiff.TopCountsJson(fixtureDiff.mismatchRows)
               << ",\"mismatchColumnsTop\":" << fixtureDiff.TopCountsJson(fixtureDiff.mismatchColumns)
               << ",\"fixtureOffsetDiagnostics\":";
        if (!options.diagnoseFixtureOffsets) {
            result << "null";
        } else {
            result << "{\"candidates\":[";
            size_t bestIndex = 0;
            for (size_t index = 1; index < fixtureOffsetDiagnostics.size(); ++index) {
                const FixtureDiff& candidate = fixtureOffsetDiagnostics[index].diff;
                const FixtureDiff& best = fixtureOffsetDiagnostics[bestIndex].diff;
                if (candidate.mismatchPixels < best.mismatchPixels
                    || (candidate.mismatchPixels == best.mismatchPixels
                        && candidate.expectedOutOfBoundsPixels < best.expectedOutOfBoundsPixels)) bestIndex = index;
            }
            for (size_t index = 0; index < fixtureOffsetDiagnostics.size(); ++index) {
                if (index != 0) result << ',';
                const FixtureOffsetDiagnostic& diagnostic = fixtureOffsetDiagnostics[index];
                const FixtureDiff& candidate = diagnostic.diff;
                result << "{\"dx\":" << diagnostic.dx << ",\"dy\":" << diagnostic.dy
                       << ",\"offset\":{\"x\":" << (static_cast<int>(options.fixtureOffsetX) + diagnostic.dx)
                       << ",\"y\":" << (static_cast<int>(options.fixtureOffsetY) + diagnostic.dy) << "}"
                       << ",\"comparedPixels\":" << candidate.comparedPixels
                       << ",\"skippedPixels\":" << candidate.skippedPixels
                       << ",\"expectedOutOfBoundsPixels\":" << candidate.expectedOutOfBoundsPixels
                       << ",\"mismatchPixels\":" << candidate.mismatchPixels
                       << ",\"mismatchEdgePixels\":" << candidate.mismatchEdgePixels
                       << ",\"maxChannelDiff\":" << static_cast<unsigned>(candidate.maxChannelDiff) << '}';
            }
            const FixtureOffsetDiagnostic& best = fixtureOffsetDiagnostics[bestIndex];
            result << "],\"best\":{\"dx\":" << best.dx << ",\"dy\":" << best.dy
                   << ",\"mismatchPixels\":" << best.diff.mismatchPixels
                   << ",\"expectedOutOfBoundsPixels\":" << best.diff.expectedOutOfBoundsPixels << "}}";
        }
        result
               << ",\"passed\":" << (fixturePassed ? "true" : "false") << "}";
    }
    result
           << ",\"fixturePassed\":" << (fixturePassed ? "true" : "false")
           << ",\"acquireAttempts\":" << acquireAttempts << ",\"waitedMs\":" << waitedMs
           << ",\"accumulatedFrames\":" << frameInfo.AccumulatedFrames
           << ",\"lastPresentTime\":" << frameInfo.LastPresentTime.QuadPart
           << ",\"totalMetadataBufferSize\":" << frameInfo.TotalMetadataBufferSize
           << ",\"pointer\":{\"visible\":" << (pointerVisible ? "true" : "false")
           << ",\"x\":" << frameInfo.PointerPosition.Position.x << ",\"y\":" << frameInfo.PointerPosition.Position.y
           << ",\"shapeBufferSize\":" << frameInfo.PointerShapeBufferSize << "}"
           << ",\"pointerInsideRegion\":" << (pointerInsideRegion ? "true" : "false")
           << ",\"cursorPolicy\":\"pointer metadata is not composited by this helper\""
           << ",\"pointerCompositedByHelper\":false,\"cursorExcluded\":false,\"cursorExclusionStatus\":\"not-composited-by-helper; pixel exclusion unverified\""
           << ",\"pixelsPersisted\":false,\"acceptancePassed\":false}";
    return result.str();
}

int WindowGeometry(const Options& options, const std::vector<AdapterRecord>& records, std::string* json) {
    auto fail = [&](const char* reason) {
        *json = std::string("{\"status\":\"geometry-unverified\",\"reason\":") + JsonEscape(reason)
            + ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}";
        return 2;
    };
    const HWND window = reinterpret_cast<HWND>(options.windowHandle);
    DWORD pid = 0;
    if (!IsWindow(window) || !GetWindowThreadProcessId(window, &pid) || pid != options.windowProcessId)
        return fail("window-handle-or-owner-mismatch");
    if (!IsWindowVisible(window) || IsIconic(window)) return fail("window-not-visible");
    RECT client{};
    POINT origin{}, end{};
    if (!GetClientRect(window, &client)) return fail("GetClientRect-failed");
    origin = { client.left, client.top }; end = { client.right, client.bottom };
    if (!ClientToScreen(window, &origin) || !ClientToScreen(window, &end)) return fail("ClientToScreen-failed");
    const HMONITOR monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONULL);
    MONITORINFOEXW info{}; info.cbSize = sizeof(info);
    if (!monitor || !GetMonitorInfoW(monitor, &info)) return fail("window-monitor-unavailable");
    if (end.x <= origin.x || end.y <= origin.y || origin.x < info.rcMonitor.left || origin.y < info.rcMonitor.top
        || end.x > info.rcMonitor.right || end.y > info.rcMonitor.bottom) return fail("client-spans-or-exceeds-monitor");
    Options request;
    request.outputDeviceNameSpecified = true; request.outputDeviceName = info.szDevice;
    SelectedOutput selected;
    std::string status, reason;
    if (!SelectOutput(request, records, &selected, &status, &reason)) return fail("monitor-output-identity-not-unique");
    const RECT& desktop = selected.output.DesktopCoordinates;
    if (!EqualRect(&desktop, &info.rcMonitor) || selected.output.Monitor != monitor)
        return fail("monitor-and-DXGI-geometry-disagree");
    RECT finalClient{}; POINT finalOrigin{}, finalEnd{}; DWORD finalPid = 0;
    if (!GetWindowThreadProcessId(window, &finalPid) || finalPid != pid || !GetClientRect(window, &finalClient))
        return fail("window-changed-during-measurement");
    finalOrigin = { finalClient.left, finalClient.top }; finalEnd = { finalClient.right, finalClient.bottom };
    if (!ClientToScreen(window, &finalOrigin) || !ClientToScreen(window, &finalEnd)
        || finalOrigin.x != origin.x || finalOrigin.y != origin.y || finalEnd.x != end.x || finalEnd.y != end.y
        || MonitorFromWindow(window, MONITOR_DEFAULTTONULL) != monitor) return fail("window-changed-during-measurement");
    std::ostringstream result;
    result << "{\"status\":\"ok\",\"mode\":\"window-geometry\",\"geometryVerified\":true,\"coordinateSpace\":\"physical-desktop-pixels\","
           << SelectionMetadataJson(request, selected)
           << ",\"windowProcessId\":" << pid << ",\"clientPhysicalBounds\":{\"x\":" << origin.x << ",\"y\":" << origin.y
           << ",\"width\":" << end.x - origin.x << ",\"height\":" << end.y - origin.y << '}'
           << ",\"displayLocalOffset\":{\"x\":" << static_cast<int64_t>(origin.x) - desktop.left
           << ",\"y\":" << static_cast<int64_t>(origin.y) - desktop.top << '}'
           << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}";
    *json = result.str();
    return 0;
}

int RunProbe(const Options& options, std::string* json) {
    DpiAwarenessScope dpiAwareness;
    if (!dpiAwareness.ready()) {
        *json = JsonStatus("error", "SetThreadDpiAwarenessContext", HRESULT_FROM_WIN32(GetLastError()));
        return 1;
    }
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const bool comInitialized = SUCCEEDED(hr);
    if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) {
        *json = JsonStatus("error", "CoInitializeEx", hr);
        return 1;
    }

    ComPtr<IDXGIFactory1> factory;
    hr = CreateDXGIFactory1(IID_PPV_ARGS(factory.put()));
    if (FAILED(hr)) {
        *json = JsonStatus("error", "CreateDXGIFactory1", hr);
        if (comInitialized) CoUninitialize();
        return 1;
    }

    std::vector<AdapterRecord> records;
    hr = EnumerateAdaptersAndOutputs(factory.get(), &records);
    if (FAILED(hr)) {
        *json = JsonStatus("error", "EnumerateAdaptersAndOutputs", hr);
        if (comInitialized) CoUninitialize();
        return 1;
    }
    if (options.mode == Options::Mode::WindowGeometry) {
        const int result = WindowGeometry(options, records, json);
        if (comInitialized) CoUninitialize();
        return result;
    }
    if (options.mode == Options::Mode::ListOutputs) {
        std::ostringstream inventory;
        inventory << "{\"status\":\"ok\",\"route\":\"DXGI Desktop Duplication\""
                  << ",\"mode\":\"list-outputs\",\"selectionBasis\":\"none\""
                  << ",\"selectionRequest\":" << SelectionRequestJson(options)
                  << ",\"adapterCount\":" << records.size() << ",\"adapters\":[";
        for (size_t index = 0; index < records.size(); ++index) {
            if (index != 0) inventory << ',';
            inventory << AdapterJson(records[index], true);
        }
        inventory << "],\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false}";
        *json = inventory.str();
        if (comInitialized) CoUninitialize();
        return 0;
    }

    SelectedOutput selected;
    std::string selectionStatus;
    std::string selectionReason;
    if (!SelectOutput(options, records, &selected, &selectionStatus, &selectionReason)) {
        *json = SelectionFailureJson(options, records, selectionStatus, selectionReason);
        if (comInitialized) CoUninitialize();
        return 2;
    }

    ComPtr<IDXGIAdapter1> adapter;
    hr = factory->EnumAdapters1(selected.adapterIndex, adapter.put());
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson("error", "EnumAdapters1", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return 1;
    }

    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    D3D_FEATURE_LEVEL featureLevel = D3D_FEATURE_LEVEL_9_1;
    const UINT deviceFlags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    hr = D3D11CreateDevice(adapter.get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, deviceFlags, nullptr, 0,
                           D3D11_SDK_VERSION, device.put(), &featureLevel, context.put());
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson("error", "D3D11CreateDevice", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return 1;
    }

    ComPtr<IDXGIOutput> output;
    hr = adapter->EnumOutputs(selected.outputIndex, output.put());
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson("error", "EnumOutputs", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return 1;
    }

    DXGI_OUTPUT_DESC outputDescription{};
    hr = output->GetDesc(&outputDescription);
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson("error", "IDXGIOutput::GetDesc", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return 1;
    }
    if (!SameDeviceName(outputDescription.DeviceName, selected.output.DeviceName)) {
        *json = SelectionFailureJson(options, records, "selection-required", "output inventory changed while selecting the requested device; re-enumerate and retry");
        if (comInitialized) CoUninitialize();
        return 2;
    }

    ComPtr<IDXGIOutput1> output1;
    hr = output->QueryInterface(IID_PPV_ARGS(output1.put()));
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson("error", "IDXGIOutput::QueryInterface(IDXGIOutput1)", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return 1;
    }

    ComPtr<IDXGIOutputDuplication> duplication;
    hr = output1->DuplicateOutput(device.get(), duplication.put());
    if (FAILED(hr)) {
        *json = SelectedOperationErrorJson(options.mode == Options::Mode::Capability ? "inconclusive" : "error",
                                           "IDXGIOutput1::DuplicateOutput", hr, options, selected);
        if (comInitialized) CoUninitialize();
        return options.mode == Options::Mode::Capability ? 0 : 1;
    }

    std::ostringstream result;
    result << "{\"status\":\"ok\",\"route\":\"DXGI Desktop Duplication\""
           << ",\"mode\":" << JsonEscape(options.mode == Options::Mode::Capability ? "capability" : "capture")
           << ",\"comInitialized\":" << (comInitialized ? "true" : "false")
           << ',' << SelectionMetadataJson(options, selected)
           << ",\"duplicateOutput\":true"
           << ",\"timeoutMs\":" << options.timeoutMs
           << ",\"cursorPolicy\":\"pointer metadata is not composited by this helper\""
           << ",\"pointerCompositedByHelper\":false"
           << ",\"cursorExcluded\":false"
           << ",\"cursorExclusionStatus\":\"not-composited-by-helper; pixel exclusion unverified\""
           << ",\"nativeReadbackAttempted\":false"
           << ",\"pixelsPersisted\":false"
           << ",\"acceptancePassed\":false"
           << "}";

    if (options.mode == Options::Mode::Capture) {
        DXGI_OUTDUPL_FRAME_INFO frameInfo{};
        ComPtr<IDXGIResource> resource;
        const ULONGLONG captureStartedAt = GetTickCount64();
        UINT acquireAttempts = 0;
        UINT pointerOnlyFrames = 0;
        bool presentFrameAcquired = false;
        HRESULT acquireHr = S_OK;
        const char* failureOperation = "AcquireNextFrame";
        while (GetTickCount64() - captureStartedAt < options.timeoutMs) {
            const ULONGLONG elapsed = GetTickCount64() - captureStartedAt;
            const ULONGLONG remaining = options.timeoutMs - elapsed;
            const UINT waitSliceMs = static_cast<UINT>((std::min)(remaining, static_cast<ULONGLONG>(250)));
            ++acquireAttempts;
            acquireHr = duplication->AcquireNextFrame(waitSliceMs, &frameInfo, resource.put());
            if (acquireHr == DXGI_ERROR_WAIT_TIMEOUT) continue;
            if (FAILED(acquireHr)) break;
            if (frameInfo.AccumulatedFrames == 0) {
                ++pointerOnlyFrames;
                const HRESULT releaseHr = duplication->ReleaseFrame();
                resource.reset();
                if (FAILED(releaseHr)) {
                    acquireHr = releaseHr;
                    failureOperation = "ReleaseFrame";
                    break;
                }
                continue;
            }
            presentFrameAcquired = true;
            break;
        }
        const UINT64 waitedMs = GetTickCount64() - captureStartedAt;
        if (FAILED(acquireHr) && acquireHr != DXGI_ERROR_WAIT_TIMEOUT) {
            result.str(std::string());
            result.clear();
            result << "{\"status\":\"error\",\"route\":\"DXGI Desktop Duplication\",\"operation\":" << JsonEscape(failureOperation)
                   << ",\"hresult\":" << JsonEscape(HResult(acquireHr))
                   << ",\"timeoutMs\":" << options.timeoutMs
                   << ",\"waitedMs\":" << waitedMs << ",\"acquireAttempts\":" << acquireAttempts
                   << ",\"pointerOnlyFrames\":" << pointerOnlyFrames
                   << ",\"readbackInconclusive\":true"
                   << ",\"readbackRequested\":" << (options.readbackMeta ? "true" : "false")
                   << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false"
                   << "}";
        } else if (!presentFrameAcquired) {
            result.str(std::string());
            result.clear();
            result << "{\"status\":\"timeout\",\"route\":\"DXGI Desktop Duplication\",\"operation\":\"AcquireNextFrame\""
                   << ",\"hresult\":" << JsonEscape(HResult(DXGI_ERROR_WAIT_TIMEOUT))
                   << ",\"readbackRequested\":" << (options.readbackMeta ? "true" : "false")
                   << ",\"timeoutMs\":" << options.timeoutMs << ",\"waitedMs\":" << waitedMs
                   << ",\"acquireAttempts\":" << acquireAttempts << ",\"pointerOnlyFrames\":" << pointerOnlyFrames
                   << ",\"readbackInconclusive\":true," << "\"reason\":\"no-present-frame-before-deadline\""
                   << ",\"nativeReadbackAttempted\":false,\"pixelsPersisted\":false,\"acceptancePassed\":false"
                   << "}";
        } else {
            result.str(std::string());
            result.clear();
            result << FrameResult(duplication.get(), device.get(), context.get(), resource.get(), frameInfo,
                                  outputDescription, options, selected, acquireAttempts, waitedMs);
        }
    }

    *json = result.str();
    if (comInitialized) CoUninitialize();
    return 0;
}

} // namespace

int wmain(int argc, wchar_t** argv) {
    Options options;
    if (!ParseOptions(argc, argv, &options)) {
        std::cout << "{\"status\":\"invalid-arguments\",\"usage\":\"--self-check | --list-outputs | --window-geometry --window-handle DECIMAL --window-process-id PID | --capability | --capture [--output-device-name NAME] [--adapter-vendor-id N --adapter-device-id N] [--allow-index-fallback --adapter-index N --output-index N] [--timeout-ms N] [--readback-meta]\",\"pixelsPersisted\":false}\n";
        return 2;
    }
    if (options.mode == Options::Mode::SelfCheck) {
        const std::string result = SelfCheck();
        std::cout << result << '\n';
        return result.find("\"status\":\"ok\"") != std::string::npos ? 0 : 1;
    }

    std::string json;
    const int exitCode = RunProbe(options, &json);
    std::cout << json << '\n';
    return exitCode;
}
