import Foundation
import CoreFoundation
import Darwin

// One launch, one queue, two inherited stdio pipes. This transport grants no store authority.
final class MembershipStorePipe {
    enum Control {
        case failed, eof, settled
    }
    private static let frameLimit = 196608
    private let queue = DispatchQueue(label: "ai.baishang.desktop.membership-pipe")
    private let gate = NSLock()
    private var revoked = false
    private let reader: FileHandle
    private let writer: FileHandle
    private let executeRequest: (Data) throws -> (exitCode: Int, stdout: String)
    private let onControl: (MembershipStorePipe, Control) -> Void
    private var readSource: DispatchSourceRead?
    private var writeSource: DispatchSourceWrite?
    private var readStarted = false
    private var writeActive = false
    private var revocationApplied = false
    private var stopped = false
    private var failed = false
    private var line = Data()
    private var lineStartedWhilePending = false
    private var pendingRequest: (id: Int64, bytes: Data)?
    private var pendingID: Int64?
    private var lastID: Int64 = 0
    private var reply = Data()
    private var replyOffset = 0

    init(reader: FileHandle, writer: FileHandle,
         executeRequest: @escaping (Data) throws -> (exitCode: Int, stdout: String),
         onControl: @escaping (MembershipStorePipe, Control) -> Void) throws {
        self.reader = reader; self.writer = writer; self.executeRequest = executeRequest; self.onControl = onControl
        for handle in [reader, writer] {
            let fd = handle.fileDescriptor
            let flags = fcntl(fd, F_GETFL)
            guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0,
                  fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else {
                try? reader.close(); try? writer.close()
                throw CocoaError(.fileReadUnknown)
            }
        }
        let reads = DispatchSource.makeReadSource(fileDescriptor: reader.fileDescriptor, queue: queue)
        reads.setEventHandler { [weak self] in self?.readAvailable() }
        reads.setCancelHandler { try? reader.close() }
        readSource = reads
        let writes = DispatchSource.makeWriteSource(fileDescriptor: writer.fileDescriptor, queue: queue)
        writes.setEventHandler { [weak self] in self?.flushReply() }
        writes.setCancelHandler { [weak self] in
            try? writer.close()
            self?.emit(.settled)
        }
        writeSource = writes
    }

    deinit {
        if let source = readSource { source.cancel(); if !readStarted { source.resume() } }
        if let source = writeSource { source.cancel(); if !writeActive { source.resume() } }
    }

    func start() {
        queue.async { [self] in
            guard !stopped, !readStarted, let source = readSource else { return }
            readStarted = true; source.resume()
        }
    }

    // The lock never encloses parsing, store work, blocking IO, or a main-queue wait.
    // An operation which acquired this gate before revocation may finish, but cannot reply.
    func revoke() {
        gate.lock()
        let changed = !revoked
        revoked = true
        gate.unlock()
        if changed { queue.async { [self] in applyRevocation() } }
    }

    // Launch failure/deadline cleanup never fabricates an EOF observation.
    func stop() {
        revoke()
        queue.async { [self] in stopReading() }
    }

    private var isRevoked: Bool {
        gate.lock(); defer { gate.unlock() }
        return revoked
    }

    private func applyRevocation() {
        gate.lock()
        let shouldRevoke = revoked
        gate.unlock()
        guard shouldRevoke else { return }
        if !revocationApplied {
            revocationApplied = true
            pendingRequest = nil; pendingID = nil
            reply.removeAll(keepingCapacity: false); replyOffset = 0
        }
        if let source = writeSource {
            source.cancel()
            if !writeActive { source.resume() }
            writeActive = false; writeSource = nil
        }
    }

    private func stopReading() {
        guard !stopped else { return }
        stopped = true; line.removeAll(keepingCapacity: false); lineStartedWhilePending = false
        if let source = readSource {
            source.cancel()
            if !readStarted { source.resume() }
            readSource = nil
        }
    }

    private func emit(_ event: Control) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.onControl(self, event)
        }
    }

    private func protocolFailure() {
        revoke(); applyRevocation()
        guard !failed else { return }
        failed = true; emit(.failed)
    }

    private func readAvailable() {
        guard !stopped else { return }
        applyRevocation()
        var bytes = [UInt8](repeating: 0, count: 8192)
        // Bound each callback as well as each frame; let close/revoke callbacks run.
        for _ in 0..<8 {
            let count = Darwin.read(reader.fileDescriptor, &bytes, bytes.count)
            if count == 0 {
                let incomplete = !line.isEmpty
                revoke(); applyRevocation(); stopReading()
                if incomplete { protocolFailure() }
                emit(.eof); return
            }
            if count < 0 {
                if errno == EAGAIN || errno == EWOULDBLOCK { return }
                if errno == EINTR { continue }
                protocolFailure(); stopReading(); return
            }
            for byte in bytes.prefix(count) {
                if byte == 10 {
                    let frame = line, startedWhilePending = lineStartedWhilePending
                    line = Data(); lineStartedWhilePending = false
                    consume(frame, startedWhilePending: startedWhilePending)
                    if stopped { return }
                } else {
                    guard line.count < Self.frameLimit else {
                        protocolFailure(); stopReading(); return
                    }
                    if line.isEmpty { lineStartedWhilePending = pendingID != nil }
                    line.append(byte)
                }
            }
            applyRevocation()
        }
    }

    // Foundation validates JSON syntax; reject duplicate keys (including escaped aliases).
    // This scanner is reused from the frozen store core's uniqueJSONObject, not a new parser.
    private static func object(_ data: Data) -> (fields: [String: Any], id: Int64?)? {
        guard String(data: data, encoding: .utf8) != nil, !data.contains(0),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let bytes = [UInt8](data)
        var scopes: [Set<String>?] = [], i = 0
        var identifier: Int64?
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
                    if scopes.count == 1, key == "id" {
                        var start = after + 1
                        while start < bytes.count && [9, 10, 13, 32].contains(bytes[start]) { start += 1 }
                        var end = start
                        while end < bytes.count && ![9, 10, 13, 32, 44, 125].contains(bytes[end]) { end += 1 }
                        // JSONDecoder/NSNumber can round near-MAX_SAFE_INTEGER fractions.
                        // The actual relay's JSON.stringify emits this canonical decimal spelling.
                        if let token = String(bytes: bytes[start..<end], encoding: .utf8),
                           let value = Int64(token), (1...9007199254740991).contains(value), String(value) == token {
                            identifier = value
                        }
                    }
                }
            default: break
            }
            i += 1
        }
        return (object, identifier)
    }

    private static func requestBytes(_ request: Any?) -> Data? {
        guard let request = request as? [String: Any], let op = request["op"] as? String else { return nil }
        if op == "publish-plan" {
            guard let data = try? JSONSerialization.data(withJSONObject: request),
                  validPublishPlanRequest(data) else { return nil }
        } else if op == "credential" {
            guard let data = try? JSONSerialization.data(withJSONObject: request),
                  validCredentialRequest(data) else { return nil }
        } else if op == "read" {
            guard Set(request.keys) == Set(["op"])
                    || (Set(request.keys) == Set(["op", "origin"]) && request["origin"] is String) else { return nil }
        } else {
            guard op == "cas",
                  Set(request.keys) == Set(["op", "expectedBase64", "nextBase64"])
                    || (Set(request.keys) == Set(["op", "origin", "expectedBase64", "nextBase64"]) && request["origin"] is String),
                  base64Field(request["nextBase64"]),
                  request["expectedBase64"] is NSNull || base64Field(request["expectedBase64"]) else { return nil }
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: request), bytes.count <= 96 * 1024 else { return nil }
        return bytes
    }

    private static func base64Field(_ value: Any?) -> Bool {
        // Match the relay's field bound. Canonical Base64/envelope/CAS validation belongs to the store core.
        guard let text = value as? String else { return false }
        return text.utf16.count <= 43692
    }

    private func consume(_ frame: Data, startedWhilePending: Bool) {
        guard let parsed = Self.object(frame), let event = parsed.fields["event"] as? String else {
            protocolFailure(); return
        }
        let object = parsed.fields
        switch event {
        case "membership-store":
            guard !isRevoked else { return }
            guard Set(object.keys) == Set(["event", "id", "request"]),
                  let id = parsed.id, id > lastID, !startedWhilePending, pendingID == nil,
                  let bytes = Self.requestBytes(object["request"]) else {
                protocolFailure(); return
            }
            gate.lock()
            guard !revoked else { gate.unlock(); return }
            lastID = id
            pendingID = id; pendingRequest = (id, bytes)
            queue.async { [self] in performPendingRequest() }
            gate.unlock()
        default: protocolFailure()
        }
    }

    private func performPendingRequest() {
        // Acquiring this gate is the operation-start linearization point. Revocation never waits for the operation.
        gate.lock()
        let request = revoked ? nil : pendingRequest
        pendingRequest = nil
        gate.unlock()
        guard let request = request, pendingID == request.id else { applyRevocation(); return }
        let result: (exitCode: Int, stdout: String)
        do { result = try executeRequest(request.bytes) }
        catch { protocolFailure(); return } // A committed/unknown result must never be retried or replaced by not_attempted.
        guard !isRevoked, pendingID == request.id else { applyRevocation(); return }
        guard result.exitCode == 0 || result.exitCode == 1, result.stdout.utf8.count <= 131072,
              Self.object(Data(result.stdout.utf8)) != nil,
              var encoded = try? JSONSerialization.data(withJSONObject: ["id": request.id,
                "reply": ["exitCode": result.exitCode, "stdout": result.stdout]]),
              encoded.count <= Self.frameLimit else { protocolFailure(); return }
        encoded.append(10); reply = encoded; replyOffset = 0
        if let source = writeSource, !writeActive { writeActive = true; source.resume() }
    }

    private func flushReply() {
        // Catch a queued second request/EOF before emitting the first reply, including while the slot was busy.
        readAvailable()
        guard !isRevoked, pendingID != nil, replyOffset < reply.count else { applyRevocation(); return }
        gate.lock()
        guard !revoked else { gate.unlock(); applyRevocation(); return }
        let count = reply.withUnsafeBytes { buffer in
            Darwin.write(writer.fileDescriptor, buffer.baseAddress!.advanced(by: replyOffset), min(8192, reply.count - replyOffset))
        }
        let failure = errno
        gate.unlock()
        if count < 0 {
            if failure == EAGAIN || failure == EWOULDBLOCK || failure == EINTR { return }
            protocolFailure(); return
        }
        guard count > 0 else { protocolFailure(); return }
        replyOffset += count
        if replyOffset == reply.count {
            reply.removeAll(keepingCapacity: false); replyOffset = 0; pendingID = nil
            if let source = writeSource, writeActive { source.suspend(); writeActive = false }
        }
    }

}
