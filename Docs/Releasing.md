# Release procedure

Source publication and binary publication are separate decisions. An experimental source release may document pending hardware acceptance; a portable binary must also pass the distribution checks below.

## Prepare a public source snapshot

Export to a new directory outside the working tree before creating the publication repository:

```powershell
node prototype/public-export.cjs ../ScreenScopes-public
```

The exporter copies the source and explicitly approved public documents, verifies their SHA-256 hashes, and prints the file inventory. It does not copy Git history, local agent instructions, caches, or internal document originals. Public documents are listed in `PUBLIC_DOC_FILES` in `prototype/source-archive.cjs`; review that list when adding documentation. The portable `SOURCE.zip` uses the same source inventory. Keep the full build inputs and their license files included.

Inspect the exported files and inventory before initializing a new Git repository there. Ignore rules do not remove already tracked files, and exporting a snapshot does not sanitize the working repository's old history. Publish only the reviewed snapshot. The exporter refuses to overwrite an existing destination.

## Validate and publish

1. Before building, check the official [Electron release history](https://github.com/electron/electron/releases) and [security advisories](https://github.com/electron/electron/security/advisories), then confirm the candidate's exact version is pinned in both `package.json` and `pnpm-lock.yaml`. Respect the configured package age policy; if a candidate is not yet eligible for a frozen install, wait rather than adding an exception. Run `pnpm audit` and `pnpm licenses list`, and review the complete upstream runtime notices for the candidate. Investigate any findings before proceeding.
2. Build from a clean checkout using [BUILDING.md](../BUILDING.md). Keep the lockfile frozen and rebuild the native worker after source or build-script changes.
3. Run the local checks listed in `BUILDING.md`. Test the packaged application on a clean Windows x64 machine when available. Record the release commit, toolchain versions, checks actually executed, and remaining GPU/DPI/recovery limitations in the release notes. Do not treat checks on one GPU as universal acceptance.
4. Use the portable-release command with unused output paths. Verify the resulting ZIP's SHA-256 against its sidecar. Extract the ZIP into a new user-writable directory, check the manifest and all file hashes, and launch its root `Start-ScreenScopes.cmd`. Confirm that it runs without an installed Node.js, compiler, or SDK.
5. Check the root `LICENSE`, `BUILDING.md`, `SOURCE.md`, `SOURCE.zip`, `THIRD_PARTY_NOTICES.md`, `runtime/LICENSE`, and `runtime/LICENSES.chromium.html`. Unpack `SOURCE.zip` separately, follow its build instructions, and confirm the native source and scripts match the binary's source state. Read the packaged README and follow every local link.
6. Publish the source commit and version tag before creating the matching GitHub Release. Attach the portable ZIP and its checksum file. Keep the matching source accessible at no further charge wherever the binary is offered; the included source archive must remain inside redistributed portable ZIPs. Describe the license as `GPL-3.0-or-later`, and retain all upstream notices. Do not upload local caches or unrelated archives.
7. Enable GitHub private vulnerability reporting and verify that the channel described in `SECURITY.md` is available. Review the repository's visibility, description, license detection, default branch, contribution instructions, and actual source files before announcing it.

The application grants GPL rights to its original code, documentation, and generated fixtures. It does not relicense third-party components or user-imported images. When upstream components require corresponding source or additional notices, provide those materials as their licenses require; the project source ZIP is not a substitute for upstream obligations.
