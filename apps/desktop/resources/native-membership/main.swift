import Foundation
import Darwin

// Protocol-only executable. Packaging owns the immutable path and signed identities.
private var activePipe: MembershipStorePipe?
private var failureExit: Int32 = 0

private func preparePrivateCarrier() throws {
    guard CommandLine.arguments.count == 1 else { throw StoreFailure(code: "INVALID_REQUEST") }
    var limit = rlimit(rlim_cur: 0, rlim_max: 0)
    guard setrlimit(RLIMIT_CORE, &limit) == 0 else { throw StoreFailure(code: "ACCESS_DENIED") }
    var observed = rlimit()
    guard getrlimit(RLIMIT_CORE, &observed) == 0,
          observed.rlim_cur == 0, observed.rlim_max == 0 else { throw StoreFailure(code: "ACCESS_DENIED") }
    var action = sigaction()
    action.__sigaction_u.__sa_handler = SIG_IGN
    sigemptyset(&action.sa_mask)
    guard sigaction(SIGPIPE, &action, nil) == 0 else { throw StoreFailure(code: "ACCESS_DENIED") }
    for fd in [STDIN_FILENO, STDOUT_FILENO] {
        var value = stat()
        guard fstat(fd, &value) == 0, [S_IFIFO, S_IFSOCK].contains(value.st_mode & S_IFMT) else {
            throw StoreFailure(code: "ACCESS_DENIED")
        }
    }
}

do {
    // Packaging smoke test: verify this executable's signed role only. Do not
    // open a carrier, authenticate a parent, create a lock, or touch a store.
    if Array(CommandLine.arguments.dropFirst()) == ["--self-check"] {
        try checkCurrentNativeMembershipSigningRole()
        exit(0)
    }
    try preparePrivateCarrier()
    let originalParent = getppid()
    _ = try readCurrentNativeMembershipGroupCandidate(expectedParentPID: originalParent)
    activePipe = try MembershipStorePipe(reader: .standardInput, writer: .standardOutput,
        executeRequest: { input in
            try encodeNativeMembershipStoreResponse(
                executeCurrentNativeMembershipStore(input, expectedParentPID: originalParent))
        }, onControl: { pipe, event in
            switch event {
            case .failed: failureExit = 1; pipe.stop()
            case .eof: pipe.stop()
            case .settled: exit(failureExit)
            }
        })
    activePipe!.start()
    dispatchMain()
} catch {
    // No raw request, response, signing details or underlying error reaches logs.
    exit(78)
}

