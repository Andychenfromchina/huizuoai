import Foundation
import CoreFoundation
import Security
import LocalAuthentication
import CryptoKit

// One separate fixed Keychain item. Membership grant service/account and its record format are unchanged.
let credentialService = "ai.baishang.desktop.electron.provider-credentials.v1"
let credentialAccount = "immutable-operations-v1"
private let credentialLedgerLimit = 1024 * 1024
private let credentialOperationLimit = 256
private let credentialValueLimit = 65536
private let credentialResponseLimit = 131072

// The carrier serializes requests; RecordStore.withLock serializes cooperating helpers.
// This latch cannot establish durability across a helper crash or loss/rollback of the Keychain item.
final class CredentialStoreState {
    fileprivate var poisoned = false
}

private struct CredentialOwner: Equatable {
    let memberId: String
    // Opaque Host identifiers use exact UTF-8 bytes, not Swift's canonical Unicode equivalence.
    static func == (lhs: CredentialOwner, rhs: CredentialOwner) -> Bool {
        lhs.memberId.utf8.elementsEqual(rhs.memberId.utf8)
    }
    var json: [String: Any] { ["platformOrigin": memberOrigin, "memberId": memberId] }
    init(_ value: Any?, code: String) throws {
        guard let value = value as? [String: Any], Set(value.keys) == Set(["platformOrigin", "memberId"]),
              value["platformOrigin"] as? String == memberOrigin,
              let member = value["memberId"] as? String, !member.isEmpty, member.utf8.count <= 256,
              !member.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
        else { throw StoreFailure(code: code) }
        memberId = member
    }
}

private func credentialOperation(_ value: Any?) -> String? {
    guard let value = value as? String, (1...128).contains(value.utf8.count),
          let first = value.utf8.first,
          (48...57).contains(first) || (65...90).contains(first) || (97...122).contains(first),
          value.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [46, 95, 58, 45].contains($0) })
    else { return nil }
    return value
}

private func credentialReference(_ value: Any?) -> String? {
    guard let value = value as? String else { return nil }
    for prefix in ["BAISHANG_MODEL_", "BAISHANG_VIDEO_"] where value.hasPrefix(prefix) && value.hasSuffix("_API_KEY") {
        let middle = value.dropFirst(prefix.count).dropLast("_API_KEY".count)
        if middle.utf8.count == 32 && middle.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) }) { return value }
    }
    return nil
}

private func credentialValue(_ value: Any?, code: String) throws -> String {
    guard let value = value as? String, value.utf8.count <= 4 * ((credentialValueLimit + 2) / 3),
          let bytes = Data(base64Encoded: value), bytes.base64EncodedString() == value,
          !bytes.isEmpty, bytes.count <= credentialValueLimit, String(data: bytes, encoding: .utf8) != nil
    else { throw StoreFailure(code: code) }
    return value
}

private struct CredentialRequest {
    let action: String
    var owner: CredentialOwner?
    var ref: String?
    var operationId: String?
    var value: String?
    init(_ data: Data) throws {
        guard data.count <= maxRequestBytes, let object = uniqueJSONObject(data),
              object["op"] as? String == "credential", let action = object["action"] as? String
        else { throw StoreFailure(code: "INVALID_REQUEST") }
        self.action = action
        if action == "capabilities" {
            guard Set(object.keys) == Set(["op", "action"]) else { throw StoreFailure(code: "INVALID_REQUEST") }
            return
        }
        guard ["read", "queryWrite", "writeOnce"].contains(action),
              let ref = credentialReference(object["ref"]) else { throw StoreFailure(code: "INVALID_REQUEST") }
        var fields: Set<String> = ["op", "action", "accountOwner", "ref"]
        if action != "read" || object["operationId"] != nil {
            guard let id = credentialOperation(object["operationId"]) else { throw StoreFailure(code: "INVALID_REQUEST") }
            operationId = id; fields.insert("operationId")
        }
        if action == "writeOnce" {
            value = try credentialValue(object["valueBase64"], code: "INVALID_REQUEST")
            fields.insert("valueBase64")
        }
        guard Set(object.keys) == fields else { throw StoreFailure(code: "INVALID_REQUEST") }
        self.ref = ref; owner = try CredentialOwner(object["accountOwner"], code: "INVALID_REQUEST")
    }
    func receipt(_ status: String) -> [String: Any] {
        ["ok": true, "accountOwner": owner!.json, "ref": ref!, "operationId": operationId!, "status": status]
    }
}

private struct CredentialEntry {
    let owner: CredentialOwner
    let ref: String
    let operationId: String
    var value: String?
    var json: [String: Any] {
        var result: [String: Any] = ["accountOwner": owner.json, "ref": ref, "operationId": operationId,
                                    "status": value == nil ? "pending" : "committed"]
        if let value = value { result["valueBase64"] = value }
        return result
    }
}

// Reused pipe framing checks the same bounded request parser without exposing its private types.
func validCredentialRequest(_ data: Data) -> Bool { (try? CredentialRequest(data)) != nil }

private func credentialEntries(_ data: Data?) throws -> [CredentialEntry] {
    guard let data = data else { return [] }
    guard !data.isEmpty, data.count <= credentialLedgerLimit, let object = uniqueJSONObject(data),
          Set(object.keys) == Set(["schemaVersion", "operations"]),
          let version = object["schemaVersion"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1,
          let rows = object["operations"] as? [[String: Any]], rows.count <= credentialOperationLimit
    else { throw StoreFailure(code: "STORE_CORRUPT") }
    var result: [CredentialEntry] = []
    for row in rows {
        guard let ref = credentialReference(row["ref"]), let operation = credentialOperation(row["operationId"]),
              let status = row["status"] as? String, ["pending", "committed"].contains(status),
              Set(row.keys) == Set(status == "pending" ? ["accountOwner", "ref", "operationId", "status"] : ["accountOwner", "ref", "operationId", "status", "valueBase64"])
        else { throw StoreFailure(code: "STORE_CORRUPT") }
        let owner = try CredentialOwner(row["accountOwner"], code: "STORE_CORRUPT")
        guard !result.contains(where: { $0.ref == ref || $0.owner == owner && $0.operationId == operation })
        else { throw StoreFailure(code: "STORE_CORRUPT") }
        let value = status == "committed" ? try credentialValue(row["valueBase64"], code: "STORE_CORRUPT") : nil
        result.append(CredentialEntry(owner: owner, ref: ref, operationId: operation, value: value))
    }
    return result
}

private func credentialEncode(_ rows: [CredentialEntry]) throws -> Data {
    let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "operations": rows.map(\.json)], options: [.sortedKeys])
    guard data.count <= credentialLedgerLimit, rows.count <= credentialOperationLimit else { throw StoreFailure(code: "STORE_LIMIT") }
    return data
}

private func credentialResult(_ value: [String: Any]) throws -> [String: Any] {
    guard JSONSerialization.isValidJSONObject(value),
          try JSONSerialization.data(withJSONObject: value).count <= credentialResponseLimit
    else { throw StoreFailure(code: "RESPONSE_ENCODING_FAILED") }
    return value
}

// Pure storage protocol over the injected backend and per-helper uncertainty latch. No native operation here.
// A trusted Host must authenticate owner/op/ref before this request; strings alone are not authorization.
func executeCredential(_ input: Data, store: RecordStore, state: CredentialStoreState) -> [String: Any] {
    var writeAttempted = false
    do {
        let request = try CredentialRequest(input)
        return try store.withLock {
            if state.poisoned {
                if request.action == "queryWrite" || request.action == "writeOnce" { return request.receipt("unknown") }
                throw StoreFailure(code: "SECURE_STORAGE_UNCONFIRMED")
            }
            let original = try store.read()
            var entries = try credentialEntries(original)
            if request.action == "capabilities" { return ["ok": true, "status": "available", "version": 1] }
            let owner = request.owner!, ref = request.ref!
            let byRef = entries.first(where: { $0.ref == ref })
            let byOperation = request.operationId.flatMap { id in entries.first(where: { $0.owner == owner && $0.operationId == id }) }
            if let byRef = byRef {
                guard byRef.owner == owner, request.operationId == nil || byRef.operationId == request.operationId else { throw StoreFailure(code: "CREDENTIAL_NOT_OWNED") }
            }
            if let byOperation = byOperation, byOperation.ref != ref { throw StoreFailure(code: "CREDENTIAL_OPERATION_CONFLICT") }
            if request.action == "read" {
                if let entry = byRef, let value = entry.value {
                    return try credentialResult(["ok": true, "status": "found", "accountOwner": owner.json, "ref": ref, "valueBase64": value])
                }
                return ["ok": true, "status": "missing"]
            }
            // Original pending/committed attempts are only queried, regardless of a repeated supplied value.
            if let entry = byOperation { return request.receipt(entry.value == nil ? "unknown" : "confirmed") }
            if request.action == "queryWrite" { return request.receipt("not-attempted") }
            guard entries.count < credentialOperationLimit else { throw StoreFailure(code: "STORE_LIMIT") }
            let pending = CredentialEntry(owner: owner, ref: ref, operationId: request.operationId!, value: nil)
            entries.append(pending)
            let intent = try credentialEncode(entries)
            entries[entries.count - 1].value = request.value!
            let committed = try credentialEncode(entries) // Validate capacity before either write.
            let response = try credentialResult(request.receipt("confirmed"))
            writeAttempted = true; state.poisoned = true
            try store.write(intent, original != nil)
            guard try store.read() == intent else { throw StoreFailure(code: "WRITE_READBACK_MISMATCH") }
            try store.write(committed, true)
            guard try store.read() == committed else { throw StoreFailure(code: "WRITE_READBACK_MISMATCH") }
            state.poisoned = false
            return response
        }
    } catch {
        let failure = error as? StoreFailure
        let allowed: Set<String> = ["INVALID_REQUEST", "STORE_CORRUPT", "STORE_LIMIT", "CREDENTIAL_NOT_OWNED", "CREDENTIAL_OPERATION_CONFLICT",
            "WRITE_READBACK_MISMATCH", "RESPONSE_ENCODING_FAILED", "SECURE_STORAGE_UNCONFIRMED", "SECURE_STORAGE_LOCKED", "SECURE_STORAGE_DENIED", "SECURE_STORAGE_CANCELLED", "ACCESS_DENIED", "SIGNING_REQUIRED", "OS_ERROR", "LOCK_UNAVAILABLE", "LOCK_BUSY"]
        let code = failure.map { allowed.contains($0.code) ? $0.code : "INTERNAL_ERROR" } ?? "INTERNAL_ERROR"
        return ["ok": false, "code": code, "commit": writeAttempted || state.poisoned ? "unknown" : "not_attempted"]
    }
}

#if !MEMBERSHIP_STORE_TESTS
private let nativeCredentialState = CredentialStoreState()
private func credentialSecurityFailure(_ status: OSStatus) -> StoreFailure {
    switch status {
    case errSecInteractionNotAllowed: return StoreFailure(code: "SECURE_STORAGE_LOCKED")
    case errSecAuthFailed: return StoreFailure(code: "SECURE_STORAGE_DENIED")
    case errSecUserCanceled: return StoreFailure(code: "SECURE_STORAGE_CANCELLED")
    default: return securityFailure(status)
    }
}
private func credentialQuery(boundAccessGroup: String?) throws -> [String: Any] {
    let group = try requireBoundAccessGroup(boundAccessGroup)
    let context = LAContext(); context.interactionNotAllowed = true
    return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: credentialService,
            kSecAttrAccount as String: credentialAccount, kSecAttrAccessGroup as String: group,
            kSecUseDataProtectionKeychain as String: true, kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context]
}
private func readCredentialKeychain(boundAccessGroup: String?) throws -> Data? {
    var query = try credentialQuery(boundAccessGroup: boundAccessGroup)
    query[kSecMatchLimit as String] = kSecMatchLimitOne; query[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw credentialSecurityFailure(status) }
    guard let value = result as? Data else { throw StoreFailure(code: "STORE_CORRUPT") }
    return value
}
private func writeCredentialKeychain(_ data: Data, replacing: Bool, boundAccessGroup: String?) throws {
    var query = try credentialQuery(boundAccessGroup: boundAccessGroup)
    let status: OSStatus
    if replacing {
        status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    } else {
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        status = SecItemAdd(query as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw credentialSecurityFailure(status) }
}
// Only the signed-parent-verified dispatcher calls this; the request never chooses a service/group/path.
func executeNativeCredentialStore(_ input: Data, boundAccessGroup: String?) -> [String: Any] {
    let store = RecordStore(read: { try readCredentialKeychain(boundAccessGroup: boundAccessGroup) },
        write: { try writeCredentialKeychain($0, replacing: $1, boundAccessGroup: boundAccessGroup) },
        withLock: { action in
            _ = try requireBoundAccessGroup(boundAccessGroup)
            return try withRecordLock(action)
        })
    return executeCredential(input, store: store, state: nativeCredentialState)
}
#endif

// Dedicated PLAN authority item. It never shares membership grants or API-key records.
private struct PublishPlanRequest {
    let owner: CredentialOwner
    let action: String
    let intentId: String?
    let keySha256: String?
    init(_ input: Data) throws {
        guard input.count <= 4096, let object = uniqueJSONObject(input),
              object["op"] as? String == "publish-plan", let action = object["action"] as? String,
              ["key", "status", "revoke"].contains(action) else { throw StoreFailure(code: "INVALID_REQUEST") }
        self.owner = try CredentialOwner(object["accountOwner"], code: "INVALID_REQUEST")
        self.action = action
        if action == "key" {
            guard Set(object.keys) == Set(["op", "action", "accountOwner"]) else { throw StoreFailure(code: "INVALID_REQUEST") }
            intentId = nil; keySha256 = nil
        } else {
            guard Set(object.keys) == Set(["op", "action", "accountOwner", "intentId", "keySha256"]),
                  let id = object["intentId"] as? String, id.utf8.count == 32,
                  id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  let pin = object["keySha256"] as? String, pin.utf8.count == 64,
                  pin.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { throw StoreFailure(code: "INVALID_REQUEST") }
            intentId = id; keySha256 = pin
        }
    }
}
func validPublishPlanRequest(_ input: Data) -> Bool { (try? PublishPlanRequest(input)) != nil }

func executePublishPlan(_ input: Data, store: RecordStore, random: () throws -> Data = {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw StoreFailure(code: "OS_ERROR") }
    return Data(bytes)
}) -> [String: Any] {
    var writeAttempted = false
    do {
        let request = try PublishPlanRequest(input)
        return try store.withLock {
            let current = try store.read()
            var key: Data, revoked: [String]
            if let current = current {
                guard current.count <= 65536, let record = uniqueJSONObject(current),
                      Set(record.keys) == Set(["accountOwner", "keyBase64", "revoked"]),
                      try CredentialOwner(record["accountOwner"], code: "STORE_CORRUPT") == request.owner,
                      let text = record["keyBase64"] as? String, let bytes = Data(base64Encoded: text),
                      bytes.count == 32, bytes.base64EncodedString() == text,
                      let ids = record["revoked"] as? [String], ids.count <= 1024, Set(ids).count == ids.count,
                      ids.allSatisfy({ $0.utf8.count == 32 && $0.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) })
                else { throw StoreFailure(code: "STORE_CORRUPT") }
                key = bytes; revoked = ids
            } else {
                if request.action != "key" { throw StoreFailure(code: "STORE_CORRUPT") }
                key = try random(); revoked = []
                guard key.count == 32 else { throw StoreFailure(code: "OS_ERROR") }
            }
            if let pin = request.keySha256 {
                guard SHA256.hash(data: key).map({ String(format: "%02x", $0) }).joined() == pin
                else { throw StoreFailure(code: "CONFLICT") }
            }
            let appendRevocation = request.action == "revoke" && !revoked.contains(request.intentId!)
            if appendRevocation {
                guard revoked.count < 1024 else { throw StoreFailure(code: "STORE_FULL") }
                revoked.append(request.intentId!)
            }
            if current == nil || appendRevocation {
                let next = try JSONSerialization.data(withJSONObject: ["accountOwner": request.owner.json,
                    "keyBase64": key.base64EncodedString(), "revoked": revoked], options: [.sortedKeys])
                writeAttempted = true
                try store.write(next, current != nil)
                guard try store.read() == next else { throw StoreFailure(code: "WRITE_READBACK_MISMATCH") }
            }
            return request.action == "key" ? ["ok": true, "keyBase64": key.base64EncodedString()]
                : ["ok": true, "revoked": revoked.contains(request.intentId!)]
        }
    } catch {
        let failure = error as? StoreFailure ?? StoreFailure(code: "INTERNAL_ERROR")
        return ["ok": false, "code": failure.code, "commit": writeAttempted ? "unknown" : "not_attempted"]
    }
}

#if !MEMBERSHIP_STORE_TESTS
func executeNativePublishPlan(_ input: Data, boundAccessGroup: String?) -> [String: Any] {
    do {
        let request = try PublishPlanRequest(input), group = try requireBoundAccessGroup(boundAccessGroup)
        let context = LAContext(); context.interactionNotAllowed = true
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.baishang.desktop.electron.publish-plan.v1",
            kSecAttrAccount as String: Data(request.owner.memberId.utf8).base64EncodedString(),
            kSecAttrAccessGroup as String: group, kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false, kSecUseAuthenticationContext as String: context]
        let store = RecordStore(read: {
            var readQuery = query; readQuery[kSecMatchLimit as String] = kSecMatchLimitOne; readQuery[kSecReturnData as String] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(readQuery as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess else { throw credentialSecurityFailure(status) }
            guard let data = result as? Data else { throw StoreFailure(code: "STORE_CORRUPT") }
            return data
        }, write: { data, replacing in
            let status: OSStatus
            if replacing { status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary) }
            else {
                var addQuery = query; addQuery[kSecValueData as String] = data
                addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                status = SecItemAdd(addQuery as CFDictionary, nil)
            }
            guard status == errSecSuccess else { throw credentialSecurityFailure(status) }
        }, withLock: { action in try withRecordLock(action) })
        return executePublishPlan(input, store: store)
    } catch {
        return ["ok": false, "code": (error as? StoreFailure)?.code ?? "INTERNAL_ERROR", "commit": "not_attempted"]
    }
}
#endif
