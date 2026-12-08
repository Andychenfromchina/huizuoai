/**
 * Append-only, payload-redacted tool lifecycle evidence for the Browser bridge.
 *
 * The recorder intentionally stores session and browser claim identifiers and outcome
 * codes, never tool arguments or page/model payloads. A recorder failure is
 * handled by BridgeServer as a fail-closed transport failure.
 */
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
/**
 * Minimal durable recorder. Each event is one JSONL line in a 0600 file under
 * a caller-owned directory. No browser arguments or result text are persisted.
 */
export class JsonlToolRecorder {
    filename;
    constructor(filename) {
        this.filename = filename;
        mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
        writeFileSync(filename, '', { flag: 'a', mode: 0o600 });
        chmodSync(filename, 0o600);
    }
    record(event) {
        appendFileSync(this.filename, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
    }
}
//# sourceMappingURL=tool-recorder.js.map