# Contributing

This is an experimental Windows screen-analysis application. Check [current status](Docs/CurrentStatus.md) and [build instructions](BUILDING.md) before changing capture, pixel statistics, or window behavior.

For a bug report, include the application version, Windows version, GPU model, display arrangement and scaling, reproduction steps, and expected versus observed behavior. Use a generated reference fixture when possible. Screen captures and diagnostic logs can contain private information; review and redact them before attaching them to a public issue.

Keep pull requests focused. Explain the behavior change and run the relevant regression scripts in `prototype/capture-experiments`. For native-worker changes, rebuild it and verify the portable output. State which checks ran, which failed, and which still require real hardware or desktop testing. Do not report synthetic checks as hardware acceptance.

Do not commit dependency directories, caches, executable builds, personal paths, original screen recordings, or private data. Keep public documentation and links repository-relative. Preserve existing copyright and license notices and identify any third-party material that a change introduces.

Unless explicitly agreed otherwise, contributions to the project's original material are submitted under GNU GPL version 3 or any later version (`GPL-3.0-or-later`), as described in [LICENSE](LICENSE). You must have the right to submit the contribution. Third-party components retain their own licenses.
