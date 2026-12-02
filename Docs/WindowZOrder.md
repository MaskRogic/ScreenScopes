# Window activation and topmost behavior

On Windows, view windows use Electron's `pop-up-menu` topmost level. Electron's `floating` level sets an internal flag that moves the window behind the taskbar on activation, before notifying JavaScript of focus. A subsequent native `HWND_TOPMOST` call does not clear that flag. Mixing the two settings can therefore lose topmost on the next activation.

Using `pop-up-menu` keeps the Electron placement policy consistent with the native topmost setting. A pinned window can appear above the taskbar. Focus does not toggle topmost or schedule a delayed correction. Explicit pin commands control saved intent; observed window state does not overwrite it.

References: [Electron level documentation](https://github.com/electron/electron/blob/v44.7.0/docs/api/base-window.md#winsetalwaysontopflag-level-relativelevel), [Windows implementation](https://github.com/electron/electron/blob/v44.7.0/shell/browser/native_window_views.cc), and [SetWindowPos rules](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos#remarks).

## Optional diagnostics

Run `pnpm prototype --window-state-trace`, or add `--window-state-trace` to the portable launcher, after exiting any existing instance. Recording is off by default. Logs are written to `window-state-*.jsonl` in the user data directory, normally `.cache/prototype-user-data/`, with a 2 MiB limit per run.

The recorder reads the application's own window handles and state. It does not change focus, show windows, modify z-order, or record pixels or window text. Failed native queries remain unknown/error rather than being interpreted as false. Starting again without the flag disables recording.

The headless `window-topmost-state:check` and `window-state-trace:check` commands cover intent persistence, layout synchronization, the modeled Electron activation path, and diagnostic behavior. Actual desktop validation must also confirm that activating panel and detached scope windows preserves topmost without flashing.
