// LINUX DEVELOPMENT ONLY. The App ships flock as a darwin-arm64 addon. On Linux the harness
// boots the Host for development with this no-op lock: one Host per harness root, so no
// contention exists. A gate result is never produced with this shim (lib/host.mjs refuses
// to mark a Linux run as a gate run).
export async function tryLockExclusive(_fd) {}
