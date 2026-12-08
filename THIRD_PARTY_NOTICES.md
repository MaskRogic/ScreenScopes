# Third-party notices

The dependency inventory's installed-metadata review was last completed on 2026-11-20, and runtime notice locations were last inspected on 2026-11-02. Electron is now pinned to 44.12.1 in `package.json` and `pnpm-lock.yaml`; repeat the metadata and full bundled-notice review for the release candidate before publication. Except for separately licensed third-party material, the project's original code, documentation, and generated reference fixtures are licensed under GNU GPL version 3 or any later version (`GPL-3.0-or-later`); see [LICENSE](LICENSE). This inventory does not replace upstream license texts or relicense third-party components.

## Included in the portable application

| Component | Version | License / notice | Shipped files |
| --- | --- | --- | --- |
| Electron runtime | 44.12.1 | MIT | `runtime/LICENSE` |
| Chromium and other bundled runtime components | Bundled with Electron | See the upstream component notices | `runtime/LICENSES.chromium.html` |

The portable staging process copies the complete Electron `dist` directory, including these license files. The portable-release regression checks that both runtime files and this notice are present in the generated archive. Do not replace the Chromium notice with this summary.

The application also ships its own `LICENSE`, `BUILDING.md`, `SOURCE.md`, and `SOURCE.zip`. The source archive contains the corresponding project source and build scripts, including the native DXGI worker; it does not include the Electron runtime or development tools. Electron publishes runtime source at <https://github.com/electron/electron> and the corresponding Chromium sources and build information at <https://www.electronjs.org/docs/latest/development/build-instructions-gn>. Use the shipped runtime's full component notices to identify additional upstream obligations, including source-availability requirements; a summary table alone does not fulfill them.

## Development and installation dependencies

These packages are development or installation dependencies and are not copied into the portable application as separate packages. Their license identifiers below come from installed package metadata; the package-provided license files remain available under `node_modules` after dependency installation.

| Component | Version | License | Role |
| --- | --- | --- | --- |
| TypeScript | 7.0.2 | Apache-2.0 | Development compiler |
| `@typescript/typescript-win32-x64` | 7.0.2 | Apache-2.0 | Platform compiler package |
| `vscode-jsonrpc` (vendored in TypeScript) | 9.0.0 | MIT | See `node_modules/typescript/vendor/vscode-jsonrpc/License.txt` |
| `@electron-internal/extract-zip` | 1.0.5 | BSD-2-Clause | Electron installation tooling |
| `@electron/get` | 5.1.0 | MIT | Electron installation tooling |
| `@types/node` | 24.19.2 | MIT | Development type definitions |
| `debug` | 4.4.3 | MIT | Transitive development dependency |
| `env-paths` | 3.0.0 | MIT | Transitive development dependency |
| `graceful-fs` | 4.2.11 | ISC | Transitive development dependency |
| `ms` | 2.1.3 | MIT | Transitive development dependency |
| `progress` | 2.0.3 | MIT | Transitive development dependency |
| `semver` | 7.8.5 | ISC | Transitive development dependency |
| `sumchecker` | 3.0.1 | Apache-2.0 | Transitive development dependency |
| `undici` | 7.30.1 | MIT | Optional Electron installation dependency |
| `undici-types` | 7.24.6 | MIT | Development type definitions |

TypeScript provides its own `LICENSE` and `NOTICE.txt`. `@electron-internal/extract-zip` reports BSD-2-Clause in package metadata, but its installed package did not contain a separate license text file during this check; it is not included in the portable application. If this package or its source is ever redistributed separately, obtain and retain the applicable upstream license text.

## Verification scope

Versions and license identifiers can change when dependencies change. Re-run `pnpm install --frozen-lockfile` and `pnpm licenses list` after lockfile updates, and inspect the final portable archive before each release. The audit result is separate from license compliance; a clean security audit does not establish redistribution rights.
