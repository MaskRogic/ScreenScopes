'use strict';

function nativeProbeExitCode(mode, report, exitCode, timedOut) {
  const processSucceeded = !timedOut && exitCode === 0;
  const cleanupVerified = report.cleanup?.temporaryBuildStatus === 'verified'
    && report.cleanup?.temporaryBuildRemoved === true;
  if (!processSucceeded || !cleanupVerified) return 1;
  if (mode === 'list-outputs' || mode === 'window-geometry') return report.status === 'ok' ? 0 : 1;
  // Capability and capture retain the existing, deliberately unpassed acceptance gate.
  return report.nativeReadbackAttempted === true && report.acceptancePassed === true ? 0 : 1;
}

module.exports = { nativeProbeExitCode };
