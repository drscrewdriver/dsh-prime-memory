'use strict';

/**
 * Local embedding ONNX session options shared by the child and worker channels.
 *
 * Issue #100: on macOS, the reporter's M4/ORT 1.24.3 setup repeatedly hit
 * SIGTRAP inside BFCArena::Extend -> operator new -> malloc_zone_memalign.
 * Disabling CPU arena allocation alongside the existing mem-pattern guard
 * stopped the crash in their real-model run. Keep this switch macOS-only:
 * there is no evidence that other platforms need it, and we do not want to
 * pay an unverified memory or latency cost there.
 */
function embeddingSessionOptions(platform = process.platform) {
  return {
    enableMemPattern: false,
    ...(platform === 'darwin' ? { enableCpuMemArena: false } : {}),
  };
}

module.exports = { embeddingSessionOptions };
