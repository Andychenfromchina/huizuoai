import Foundation
import CryptoKit

// Only the production RecordStore boundary is replaced. No Keychain, pipe or parent process is opened.
final class MemoryRecord {
    var value: Data?
    var reads = 0
    var writes = 0
    var locks = 0
    var fault = ""
    var replacementFlags: [Bool] = []
    func store() -> RecordStore {
        RecordStore(read: {
            self.reads += 1
            if self.fault == "read-failed" { throw StoreFailure(code: "ACCESS_DENIED") }
            return self.value
        }, write: { value, replacing in
            self.writes += 1
            self.replacementFlags.append(replacing)
            if self.fault == "write-failed" { throw StoreFailure(code: "OS_ERROR") }
            self.value = self.fault == "readback-mismatch" ? Data("{}".utf8) : value
            if self.fault == "write-then-failed" { throw StoreFailure(code: "OS_ERROR") }
        }, withLock: { action in
            self.locks += 1
            if self.fault == "locked" { throw StoreFailure(code: "ACCESS_DENIED") }
            return try action()
        })
    }
}

let scenario = CommandLine.arguments.dropFirst().first ?? ""
let disk = MemoryRecord()
let owner: [String: Any] = ["platformOrigin": memberOrigin, "memberId": "fixture-member"]
let key = Data(repeating: 0x41, count: 32)
let keyPin = SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
let intent = String(repeating: "a", count: 32)
var checks = 0
var randomCalls = 0
func json(_ object: Any) -> Data { try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) }
func check(_ condition: @autoclosure () -> Bool, _ label: String) {
    checks += 1
    if !condition() {
        FileHandle.standardError.write(Data("\(scenario): \(label)\n".utf8))
        exit(1)
    }
}
func request(_ action: String = "key") -> [String: Any] {
    var object: [String: Any] = ["op": "publish-plan", "action": action, "accountOwner": owner]
    if action != "key" { object["intentId"] = intent; object["keySha256"] = keyPin }
    return object
}
func run(_ object: [String: Any]) -> [String: Any] {
    executePublishPlan(json(object), store: disk.store(), random: { randomCalls += 1; return key })
}
func rejected(_ result: [String: Any], _ code: String, _ commit: String = "not_attempted") {
    check(result["ok"] as? Bool == false, "must reject")
    check(result["code"] as? String == code, "failure code")
    check(result["commit"] as? String == commit, "commit boundary")
    check(result["keyBase64"] == nil, "failure must not expose key")
}
func create() {
    let result = run(request())
    check(result["ok"] as? Bool == true && result["keyBase64"] as? String == key.base64EncodedString(), "create key")
    check(disk.reads == 2 && disk.writes == 1 && disk.replacementFlags == [false], "create requires readback")
}

switch scenario {
case "create-and-reuse":
    create()
    let saved = disk.value
    let again = run(request())
    check(again["ok"] as? Bool == true && again["keyBase64"] as? String == key.base64EncodedString(), "same key")
    check(disk.value == saved && disk.writes == 1 && randomCalls == 1, "existing owner does not rewrite or regenerate")
    let record = try! JSONSerialization.jsonObject(with: disk.value!) as! [String: Any]
    check(Set(record.keys) == Set(["accountOwner", "keyBase64", "revoked"]), "dedicated record shape")
case "revoke-across-instances":
    create()
    check(run(request("status"))["revoked"] as? Bool == false, "initial status")
    let revoked = run(request("revoke"))
    check(revoked["ok"] as? Bool == true && revoked["revoked"] as? Bool == true, "revoke confirms")
    check(disk.replacementFlags == [false, true], "revoke replaces original item")
    let saved = disk.value
    check(run(request("status"))["revoked"] as? Bool == true, "new store instance retains revocation")
    check(run(request("revoke"))["revoked"] as? Bool == true, "duplicate revoke is idempotent")
    check(run(request())["keyBase64"] as? String == key.base64EncodedString(), "revocation never rotates key")
    check(disk.value == saved && disk.writes == 2 && randomCalls == 1, "no duplicate revocation write")
case "wrong-owner":
    create()
    var other = request(); other["accountOwner"] = ["platformOrigin": memberOrigin, "memberId": "foreign-member"]
    rejected(run(other), "STORE_CORRUPT")
    check(disk.writes == 1, "foreign owner must not write")
case "wrong-key-pin":
    create()
    var wrong = request("revoke"); wrong["keySha256"] = String(repeating: "0", count: 64)
    rejected(run(wrong), "CONFLICT")
    check(disk.writes == 1, "wrong key pin must not revoke")
case "invalid-requests":
    var unknown = request(); unknown["extra"] = true
    var action = request(); action["action"] = "rotate"
    var origin = request(); origin["accountOwner"] = ["platformOrigin": "https://other.invalid", "memberId": "fixture-member"]
    var upper = request("status"); upper["intentId"] = String(repeating: "A", count: 32)
    var pin = request("status"); pin["keySha256"] = String(repeating: "F", count: 64)
    var missing = request("status"); missing.removeValue(forKey: "keySha256")
    for object in [unknown, action, origin, upper, pin, missing] {
        check(!validPublishPlanRequest(json(object)), "validator rejects malformed request")
        rejected(run(object), "INVALID_REQUEST")
    }
    let duplicate = Data("{\"op\":\"publish-plan\",\"action\":\"key\",\"action\":\"revoke\",\"accountOwner\":{\"platformOrigin\":\"https://bot8.ssslemon.com\",\"memberId\":\"fixture-member\"}}".utf8)
    rejected(executePublishPlan(duplicate, store: disk.store()), "INVALID_REQUEST")
    check(disk.locks == 0 && disk.reads == 0 && disk.writes == 0, "invalid input must not touch storage")
case "missing-status":
    rejected(run(request("status")), "STORE_CORRUPT")
    rejected(run(request("revoke")), "STORE_CORRUPT")
    check(disk.writes == 0 && randomCalls == 0, "missing state cannot recreate authority for status or revoke")
case "corrupt-records":
    let records: [Any] = [[:], ["accountOwner": owner, "keyBase64": "invalid", "revoked": []],
        ["accountOwner": owner, "keyBase64": key.base64EncodedString(), "revoked": [intent, intent]],
        ["accountOwner": owner, "keyBase64": key.base64EncodedString(), "revoked": [], "extra": true]]
    for record in records { disk.value = json(record); rejected(run(request()), "STORE_CORRUPT") }
    disk.value = Data("not-json".utf8); rejected(run(request()), "STORE_CORRUPT")
    check(disk.writes == 0 && randomCalls == 0, "corrupt state must not rotate key")
case "locked", "read-failed":
    disk.fault = scenario
    rejected(run(request()), "ACCESS_DENIED")
    check(disk.writes == 0 && randomCalls == 0, "access failure precedes write")
case "write-failed", "write-then-failed", "readback-mismatch":
    disk.fault = scenario
    rejected(run(request()), scenario == "readback-mismatch" ? "WRITE_READBACK_MISMATCH" : "OS_ERROR", "unknown")
    check(disk.writes == 1, "exactly one write attempt")
    if scenario == "write-then-failed" {
        disk.fault = ""
        check(run(request())["keyBase64"] as? String == key.base64EncodedString(), "later read uses persisted key")
        check(disk.writes == 1 && randomCalls == 1, "unknown write is not automatically repeated")
    }
case "revocation-readback-mismatch":
    create(); disk.fault = "readback-mismatch"
    rejected(run(request("revoke")), "WRITE_READBACK_MISMATCH", "unknown")
    check(disk.writes == 2, "one revocation attempt")
case "bad-random":
    rejected(executePublishPlan(json(request()), store: disk.store(), random: { Data(repeating: 1, count: 31) }), "OS_ERROR")
    check(disk.writes == 0, "invalid generated key cannot persist")
case "legacy-membership-credential":
    let grant = json(["kind": "grant", "payload": ["origin": memberOrigin, "accessToken": "synthetic-fixture-only"]])
    disk.value = grant
    let found = execute(json(["op": "read"]), store: disk.store())
    check(found["ok"] as? Bool == true && found["valueBase64"] as? String == grant.base64EncodedString(), "legacy membership read")
    let separate = MemoryRecord()
    let capability = json(["op": "credential", "action": "capabilities"])
    check(validCredentialRequest(capability), "legacy credential validator")
    let available = executeCredential(capability, store: separate.store(), state: CredentialStoreState())
    check(available["ok"] as? Bool == true && available["status"] as? String == "available", "legacy credential capabilities")
    check(disk.writes == 0 && separate.writes == 0, "read and capabilities do not write")
default:
    check(false, "unknown test scenario")
}

// Never serialize a production reply, key or grant. Only controlled counters leave the fixture.
let summary: [String: Any] = ["ok": true, "scenario": scenario, "checks": checks,
    "reads": disk.reads, "writes": disk.writes, "locks": disk.locks, "randomCalls": randomCalls]
FileHandle.standardOutput.write(json(summary)); FileHandle.standardOutput.write(Data("\n".utf8))
