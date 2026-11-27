import Foundation
import CoreFoundation
import Security
import LocalAuthentication
import Darwin

// Electron helper candidate. Signature/profile and real Keychain authorization require packaging validation.
let memberOrigin = "https://bot8.ssslemon.com"
let prelaunchMemberOrigin = "http://127.0.0.1:3101"
let memberService = "ai.baishang.desktop.electron.membership.v1"
let memberAccount = "membership-session/member@https://bot8.ssslemon.com"
let prelaunchMemberService = "ai.baishang.desktop.electron.membership.prelaunch.v1"
let prelaunchMemberAccount = "membership-session/member@http://127.0.0.1:3101"
let maxRecordBytes = 32 * 1024
let maxRequestBytes = 96 * 1024

// Only the two product-owned origins exist. Requests cannot choose another service or account.
func membershipRequestOrigin(_ data: Data) throws -> String {
    guard let object = uniqueJSONObject(data) else { throw StoreFailure(code: "INVALID_REQUEST") }
    if object["origin"] == nil { return memberOrigin }
    guard let origin = object["origin"] as? String,
          origin == memberOrigin || origin == prelaunchMemberOrigin else { throw StoreFailure(code: "INVALID_REQUEST") }
    return origin
}

struct StoreFailure: Error {
    let code: String
    var osStatus: OSStatus? = nil
}

func securityFailure(_ status: OSStatus) -> StoreFailure {
    switch status {
    case errSecInteractionNotAllowed, errSecAuthFailed, errSecUserCanceled:
        return StoreFailure(code: "ACCESS_DENIED", osStatus: status)
    case errSecMissingEntitlement:
        return StoreFailure(code: "SIGNING_REQUIRED", osStatus: status)
    case errSecDecode:
        return StoreFailure(code: "STORE_CORRUPT", osStatus: status)
    default:
        return StoreFailure(code: "OS_ERROR", osStatus: status)
    }
}

// Foundation validates JSON syntax. Reject duplicate object keys (including escaped aliases)
// before accepting its last-value dictionary projection; no custom JSON value parser.
func uniqueJSONObject(_ data: Data) -> [String: Any]? {
    // Foundation also accepts UTF-16/32; this wire protocol and key scanner accept UTF-8 only.
    guard String(data: data, encoding: .utf8) != nil, !data.contains(0),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    let bytes = [UInt8](data)
    var scopes: [Set<String>?] = [], i = 0
    while i < bytes.count {
        switch bytes[i] {
        case 123, 91:
            guard scopes.count < 32 else { return nil }
            scopes.append(bytes[i] == 123 ? Set<String>() : nil)
        case 125, 93: scopes.removeLast()
        case 34:
            let start = i
            i += 1
            while i < bytes.count && bytes[i] != 34 {
                if bytes[i] == 92 { i += 1 }
                i += 1
            }
            var after = i + 1
            while after < bytes.count && [9, 10, 13, 32].contains(bytes[after]) { after += 1 }
            if after < bytes.count && bytes[after] == 58 {
                guard let key = try? JSONSerialization.jsonObject(with: Data(bytes[start...i]), options: [.fragmentsAllowed]) as? String,
                      let keys = scopes.last!, !keys.contains(key) else { return nil }
                scopes[scopes.count - 1]!.insert(key)
            }
        default: break
        }
        i += 1
    }
    return object
}

// Saved login accounts share the member's Keychain record, including token-free logout markers.
// Match the Host producer's fields and UTF-16 bounds; never project away unknown fields.
private func validateLoginAccounts(_ value: Any, code: String) throws {
    guard let accounts = value as? [[String: Any]], accounts.count <= 16 else { throw StoreFailure(code: code) }
    var ids = Set<String>(), members = Set<Data>()
    let date = ISO8601DateFormatter(), fractionalDate = ISO8601DateFormatter()
    fractionalDate.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    for account in accounts {
        guard Set(account.keys) == Set(["id", "memberId", "phone", "password", "lastUsedAt", "needsPassword"]),
              let id = account["id"] as? String,
              id.range(of: #"\A[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\z"#, options: .regularExpression) != nil,
              ids.insert(id).inserted,
              let member = account["memberId"] as? String, !member.isEmpty, member.utf16.count <= 200,
              members.insert(Data(member.utf8)).inserted,
              let phone = account["phone"] as? String, phone.utf8.count == 11, phone.utf8.first == 49,
              phone.utf8.allSatisfy({ (48...57).contains($0) }),
              let password = account["password"] as? String, !password.isEmpty, password.utf16.count <= 128,
              let needsPassword = account["needsPassword"] as? NSNumber,
              CFGetTypeID(needsPassword) == CFBooleanGetTypeID(),
              let lastUsedAt = account["lastUsedAt"] as? String,
              lastUsedAt.range(of: #"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})\z"#, options: .regularExpression) != nil,
              fractionalDate.date(from: lastUsedAt) != nil || date.date(from: lastUsedAt) != nil
        else { throw StoreFailure(code: code) }
    }
}

// Persist only the owner's grant/logout and optional saved login accounts; model keys stay separate.
func validateRecord(_ data: Data, code: String, origin: String = memberOrigin) throws {
    guard !data.isEmpty, data.count <= maxRecordBytes,
          let object = uniqueJSONObject(data),
          Set(object.keys) == Set(["kind", "payload"]), object["kind"] as? String == "grant",
          let payload = object["payload"] as? [String: Any], payload["origin"] as? String == origin
    else { throw StoreFailure(code: code) }
    var keys = Set(payload.keys)
    if let accounts = payload["loginAccounts"] {
        try validateLoginAccounts(accounts, code: code)
        keys.remove("loginAccounts")
    }
    if let marker = payload["signedOut"] as? NSNumber {
        guard CFGetTypeID(marker) == CFBooleanGetTypeID(), marker.boolValue,
              keys == Set(["origin", "signedOut", "operationId", "revocation"])
                || keys == Set(["origin", "signedOut", "operationId", "revocation", "reason"]),
              payload["reason"] == nil || payload["reason"] as? String == "server_rejected",
              let operation = payload["operationId"] as? String, UUID(uuidString: operation) != nil,
              let revocation = payload["revocation"] as? String,
              ["pending", "revoked", "not_requested", "unconfirmed"].contains(revocation)
        else { throw StoreFailure(code: code) }
    } else {
        guard keys == Set(["origin", "accessToken"]) || keys == Set(["origin", "accessToken", "expiresAt"]),
              let token = payload["accessToken"] as? String, !token.isEmpty,
              payload["expiresAt"] == nil || payload["expiresAt"] is String
        else { throw StoreFailure(code: code) }
    }
}

struct Request {
    let operation: String
    let origin: String
    let expected: Data?
    let next: Data?
    init(_ data: Data) throws {
        guard data.count <= maxRequestBytes,
              let object = uniqueJSONObject(data),
              let op = object["op"] as? String else { throw StoreFailure(code: "INVALID_REQUEST") }
        operation = op
        origin = try membershipRequestOrigin(data)
        let readFields = object["origin"] == nil ? Set(["op"]) : Set(["op", "origin"])
        if op == "read", Set(object.keys) == readFields {
            expected = nil; next = nil; return
        }
        let casFields = object["origin"] == nil ? Set(["op", "expectedBase64", "nextBase64"]) : Set(["op", "origin", "expectedBase64", "nextBase64"])
        guard op == "cas", Set(object.keys) == casFields,
              let text = object["nextBase64"] as? String, let replacement = Data(base64Encoded: text),
              replacement.base64EncodedString() == text else { throw StoreFailure(code: "INVALID_REQUEST") }
        try validateRecord(replacement, code: "INVALID_REQUEST", origin: origin)
        if object["expectedBase64"] is NSNull {
            expected = nil
        } else {
            guard let text = object["expectedBase64"] as? String, let old = Data(base64Encoded: text),
                  old.base64EncodedString() == text else { throw StoreFailure(code: "INVALID_REQUEST") }
            try validateRecord(old, code: "INVALID_REQUEST", origin: origin)
            expected = old
        }
        next = replacement
    }
}

// Two backends: real Security APIs and the test-only in-memory shim. No fallback between them.
struct RecordStore {
    let read: () throws -> Data?
    let write: (_ value: Data, _ replacing: Bool) throws -> Void
    let withLock: (_ action: () throws -> [String: Any]) throws -> [String: Any]
}

func execute(_ input: Data, store: RecordStore) -> [String: Any] {
    var writeAttempted = false
    do {
        let request = try Request(input)
        return try store.withLock {
            let current = try store.read()
            if let current = current { try validateRecord(current, code: "STORE_CORRUPT", origin: request.origin) }
            if request.operation == "read" {
                if let current = current { return ["ok": true, "status": "found", "valueBase64": current.base64EncodedString()] }
                return ["ok": true, "status": "missing"]
            }
            guard current == request.expected else { throw StoreFailure(code: "CONFLICT") }
            let next = request.next!
            if current == next { return ["ok": true, "status": "unchanged", "commit": "confirmed"] }
            writeAttempted = true
            try store.write(next, current != nil)
            guard try store.read() == next else { throw StoreFailure(code: "WRITE_READBACK_MISMATCH") }
            return ["ok": true, "status": "committed", "commit": "confirmed"]
        }
    } catch {
        let failure = error as? StoreFailure ?? StoreFailure(code: "INTERNAL_ERROR")
        var response: [String: Any] = ["ok": false, "code": failure.code,
                                       "commit": writeAttempted ? "unknown" : "not_attempted"]
        if let status = failure.osStatus { response["osStatus"] = status }
        return response
    }
}

#if !MEMBERSHIP_STORE_TESTS
// ROOT must bind this exact value from the native App's verified signature/profile.
// Syntax validation is not proof of entitlement. Never infer a group or accept it from a request.
func requireBoundAccessGroup(_ value: String?) throws -> String {
    guard let value = value, !value.isEmpty, !value.contains("*"),
          !value.unicodeScalars.contains(where: {
              CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
          }) else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    return value
}

private func fixedQuery(boundAccessGroup: String?, origin: String) throws -> [String: Any] {
    let accessGroup = try requireBoundAccessGroup(boundAccessGroup)
    let context = LAContext()
    context.interactionNotAllowed = true
    let prelaunch = origin == prelaunchMemberOrigin
    return [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: prelaunch ? prelaunchMemberService : memberService,
            kSecAttrAccount as String: prelaunch ? prelaunchMemberAccount : memberAccount,
            kSecAttrAccessGroup as String: accessGroup,
            kSecUseDataProtectionKeychain as String: true, kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context]
}

private func readKeychain(boundAccessGroup: String?, origin: String) throws -> Data? {
    var query = try fixedQuery(boundAccessGroup: boundAccessGroup, origin: origin)
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw securityFailure(status) }
    guard let data = result as? Data else { throw StoreFailure(code: "STORE_CORRUPT") }
    return data
}

private func writeKeychain(_ data: Data, replacing: Bool, boundAccessGroup: String?, origin: String) throws {
    var query = try fixedQuery(boundAccessGroup: boundAccessGroup, origin: origin)
    let status: OSStatus
    if replacing {
        status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    } else {
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        status = SecItemAdd(query as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw securityFailure(status) }
}

// No secrets in this directory/file. Never unlink the lock: that would permit two lock inodes.
// This serializes cooperating helper instances only, not arbitrary authorized Keychain writers.
func withRecordLock(_ action: () throws -> [String: Any]) throws -> [String: Any] {
    guard getuid() == geteuid(), let homePointer = getpwuid(getuid())?.pointee.pw_dir else {
        throw StoreFailure(code: "LOCK_UNAVAILABLE")
    }
    let home = String(cString: homePointer)
    guard home.hasPrefix("/"), !home.split(separator: "/").contains("..") else {
        throw StoreFailure(code: "LOCK_UNAVAILABLE")
    }
    var directory = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
    guard directory >= 0 else { throw StoreFailure(code: "LOCK_UNAVAILABLE") }
    defer { close(directory) }
    let components = home.split(separator: "/").map(String.init)
        + ["Library", "Application Support", "BaishangAI", "official-electron", "membership-os-store-v1"]
    for (index, component) in components.enumerated() {
        if index >= home.split(separator: "/").count {
            if mkdirat(directory, component, 0o700) != 0 && errno != EEXIST {
                throw StoreFailure(code: "LOCK_UNAVAILABLE")
            }
        }
        let next = openat(directory, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard next >= 0 else { throw StoreFailure(code: "LOCK_UNAVAILABLE") }
        var info = stat()
        let valid = fstat(next, &info) == 0 && (info.st_uid == getuid() || info.st_uid == 0)
            && info.st_mode & 0o022 == 0
            && (index != components.count - 1 || (info.st_uid == getuid() && info.st_mode & 0o777 == 0o700))
        if !valid { close(next); throw StoreFailure(code: "LOCK_UNAVAILABLE") }
        close(directory); directory = next
    }
    let fd = openat(directory, "record.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw StoreFailure(code: "LOCK_UNAVAILABLE") }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
          info.st_uid == getuid(), info.st_nlink == 1, info.st_mode & 0o777 == 0o600 else {
        throw StoreFailure(code: "LOCK_UNAVAILABLE")
    }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
        throw StoreFailure(code: errno == EWOULDBLOCK ? "LOCK_BUSY" : "LOCK_UNAVAILABLE")
    }
    defer { flock(fd, LOCK_UN) }
    var named = stat()
    guard fstatat(directory, "record.lock", &named, AT_SYMLINK_NOFOLLOW) == 0,
          named.st_dev == info.st_dev, named.st_ino == info.st_ino else {
        throw StoreFailure(code: "LOCK_UNAVAILABLE")
    }
    return try action()
}

// Explicit native-App entry; no standalone process, stdin/stdout handling or auto-run.
// The carrier owns authenticated private transport, no-core-dump policy and secret lifetime.
private func executeNativeMembershipStore(_ input: Data, boundAccessGroup: String?, origin: String) -> [String: Any] {
    let store = RecordStore(
        read: { try readKeychain(boundAccessGroup: boundAccessGroup, origin: origin) },
        write: { try writeKeychain($0, replacing: $1, boundAccessGroup: boundAccessGroup, origin: origin) },
        withLock: { action in
            _ = try requireBoundAccessGroup(boundAccessGroup)
            return try withRecordLock(action)
        })
    return execute(input, store: store)
}

// Fixed identities; no request, environment or file can select the group or caller.
let membershipHelperIdentifier = "ai.baishang.desktop.membership-store"
let membershipParentIdentifier = "ai.baishang.desktop"

func requireNativeSigningSuccess(_ status: OSStatus) throws {
    guard status == errSecSuccess else { throw StoreFailure(code: "SIGNING_REQUIRED", osStatus: status) }
}

func selectNativeMembershipGroup(signingIdentifier: String, teamIdentifier: String,
                                 entitlements: [String: Any]) throws -> String {
    guard signingIdentifier == membershipHelperIdentifier,
          teamIdentifier.utf8.count == 10,
          teamIdentifier.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) }),
          let appID = entitlements["com.apple.application-identifier"] as? String,
          let groups = entitlements["keychain-access-groups"] as? [String],
          groups == [appID] else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    _ = try requireBoundAccessGroup(appID)
    let suffix = "." + membershipHelperIdentifier
    guard appID.hasSuffix(suffix) else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    let prefix = appID.dropLast(suffix.count)
    guard prefix.utf8.count == 10,
          prefix.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) }) else {
        throw StoreFailure(code: "SIGNING_REQUIRED")
    }
    // App identifier prefixes can differ from TeamID; use the exact signed group.
    return appID
}

private func codeRequirement(_ text: String) throws -> SecRequirement {
    var requirement: SecRequirement?
    try requireNativeSigningSuccess(SecRequirementCreateWithString(text as CFString, [], &requirement))
    guard let requirement = requirement else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    return requirement
}

private func readCurrentNativeStoreClaims() throws -> (signingIdentifier: String, teamIdentifier: String,
                                                       entitlements: [String: Any]) {
    let requirement = try codeRequirement(
        #"anchor apple generic and identifier "ai.baishang.desktop.membership-store""#)
    var code: SecCode?
    try requireNativeSigningSuccess(SecCodeCopySelf([], &code))
    guard let code = code else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    try requireNativeSigningSuccess(SecCodeCheckValidity(code, .noNetworkAccess, requirement))
    var staticCode: SecStaticCode?
    try requireNativeSigningSuccess(SecCodeCopyStaticCode(code, [], &staticCode))
    guard let staticCode = staticCode else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    var signing: CFDictionary?
    try requireNativeSigningSuccess(SecCodeCopySigningInformation(staticCode,
        SecCSFlags(rawValue: kSecCSSigningInformation), &signing))
    guard let info = signing as? [String: Any],
          let team = info[kSecCodeInfoTeamIdentifier as String] as? String else {
        throw StoreFailure(code: "SIGNING_REQUIRED")
    }
    guard let task = SecTaskCreateFromSelf(nil) else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    var identifierError: Unmanaged<CFError>?
    let identifier = SecTaskCopySigningIdentifier(task, &identifierError)
    if let error = identifierError {
        _ = error.takeRetainedValue(); throw StoreFailure(code: "SIGNING_REQUIRED")
    }
    guard let identifier = identifier else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    var entitlementError: Unmanaged<CFError>?
    let values = SecTaskCopyValuesForEntitlements(task,
        ["com.apple.application-identifier", "keychain-access-groups"] as CFArray, &entitlementError)
    if let error = entitlementError {
        _ = error.takeRetainedValue(); throw StoreFailure(code: "SIGNING_REQUIRED")
    }
    guard let entitlements = values as? [String: Any] else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    return (identifier as String, team, entitlements)
}

private func requireOriginalParent(_ expectedParentPID: pid_t, teamIdentifier: String) throws {
    guard expectedParentPID > 1, getppid() == expectedParentPID else {
        throw StoreFailure(code: "ACCESS_DENIED")
    }
    let requirement = try codeRequirement(
        "anchor apple generic and certificate leaf[subject.OU] = \"\(teamIdentifier)\" and identifier \"\(membershipParentIdentifier)\"")
    var parent: SecCode?
    try requireNativeSigningSuccess(SecCodeCopyGuestWithAttributes(nil,
        [kSecGuestAttributePid as String: expectedParentPID] as CFDictionary, [], &parent))
    guard let parent = parent else { throw StoreFailure(code: "SIGNING_REQUIRED") }
    try requireNativeSigningSuccess(SecCodeCheckValidity(parent, .noNetworkAccess, requirement))
    guard getppid() == expectedParentPID else { throw StoreFailure(code: "ACCESS_DENIED") }
}

// A live original parent and this helper's trusted signed claims are rechecked per operation.
func checkCurrentNativeMembershipSigningRole() throws {
    let claims = try readCurrentNativeStoreClaims()
    _ = try selectNativeMembershipGroup(signingIdentifier: claims.signingIdentifier,
        teamIdentifier: claims.teamIdentifier, entitlements: claims.entitlements)
}

func readCurrentNativeMembershipGroupCandidate(expectedParentPID: pid_t) throws -> String {
    let claims = try readCurrentNativeStoreClaims()
    let group = try selectNativeMembershipGroup(signingIdentifier: claims.signingIdentifier,
        teamIdentifier: claims.teamIdentifier, entitlements: claims.entitlements)
    try requireOriginalParent(expectedParentPID, teamIdentifier: claims.teamIdentifier)
    return group
}

// Authority loss closes the channel; it cannot create a new identity or authorize a retry.
func executeCurrentNativeMembershipStore(_ input: Data, expectedParentPID: pid_t) throws -> [String: Any] {
    let group = try readCurrentNativeMembershipGroupCandidate(expectedParentPID: expectedParentPID)
    if uniqueJSONObject(input)?["op"] as? String == "publish-plan" {
        return executeNativePublishPlan(input, boundAccessGroup: group)
    }
    if uniqueJSONObject(input)?["op"] as? String == "credential" {
        return executeNativeCredentialStore(input, boundAccessGroup: group)
    }
    return executeNativeMembershipStore(input, boundAccessGroup: group, origin: try membershipRequestOrigin(input))
}

// Encode the completed core result exactly once, outside the request/claims failure catch.
// On any error the caller must close its channel: do not invent not_attempted or re-execute a CAS.
func encodeNativeMembershipStoreResponse(_ result: [String: Any]) throws -> (exitCode: Int, stdout: String) {
    guard let ok = result["ok"] as? NSNumber, CFGetTypeID(ok) == CFBooleanGetTypeID(),
          JSONSerialization.isValidJSONObject(result) else { throw StoreFailure(code: "RESPONSE_ENCODING_FAILED") }
    let bytes: Data
    do { bytes = try JSONSerialization.data(withJSONObject: result) }
    catch { throw StoreFailure(code: "RESPONSE_ENCODING_FAILED") }
    guard bytes.count <= 131072, let stdout = String(data: bytes, encoding: .utf8) else {
        throw StoreFailure(code: "RESPONSE_ENCODING_FAILED")
    }
    return (ok.boolValue ? 0 : 1, stdout)
}
#endif
