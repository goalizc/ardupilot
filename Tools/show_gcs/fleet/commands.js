// commands - operation fan-out with per-vehicle ACK tracking.  The bus
// sends one message per target and tracks ACKs (ack() called by the
// link layer on COMMAND_ACK); unanswered commands are retried
// maxRetries times at ackTimeoutMs intervals.
const P = require('../protocol.js');

// kind -> [SUB_CMD, arg spec]; arg spec: p2 from op.args[key] or a
// function, p3 a constant or function of the op.
const KIND_TO_SUB = {
    authorize: [P.SUB_CMD.START_CONFIG, 'startTowSec', () => 1],
    revoke: [P.SUB_CMD.START_CONFIG, 'startTowSec', () => 0],
    start: [P.SUB_CMD.START_CONFIG, 'startTowSec', () => 1],
    reload: [P.SUB_CMD.RELOAD, null, () => 0],
    clock: [P.SUB_CMD.CLOCK_REQUEST, null, () => 0],
};

class CommandBus {
    constructor(manager, sendForSysid, ackTimeoutMs = 3000, maxRetries = 2) {
        this.manager = manager;
        this.sendForSysid = sendForSysid;
        this.ackTimeoutMs = ackTimeoutMs;
        this.maxRetries = maxRetries;
        this._pending = new Map();   // sysid -> op state
    }
    run(op) {
        if (op.kind === 'estop') {
            for (const sysid of op.targets) {
                this.sendForSysid(sysid,
                    { setMode: op.args ? op.args.modeNum : 9 });
                this._pending.set(sysid, {
                    kind: 'estop', tries: 1, state: 'pending',
                    deadline: Date.now() + this.ackTimeoutMs,
                    modeNum: op.args ? op.args.modeNum : 9,
                });
            }
            return;
        }
        const spec = KIND_TO_SUB[op.kind];
        if (!spec) throw new Error(`unknown op kind ${op.kind}`);
        for (const sysid of op.targets) {
            this._sendOnce(sysid, op);
            this._pending.set(sysid, {
                kind: op.kind, tries: 1, state: 'pending',
                deadline: Date.now() + this.ackTimeoutMs,
                p2: this._p2(op), p3: this._p3(op),
            });
        }
    }
    _p2(op) {
        const [, key] = KIND_TO_SUB[op.kind];
        return (key && op.args) ? op.args[key] : 0;
    }
    _p3(op) {
        const [, , fn] = KIND_TO_SUB[op.kind];
        return fn ? fn() : 0;
    }
    _sendOnce(sysid, op) {
        const spec = KIND_TO_SUB[op.kind];
        if (op.kind === 'estop') {
            this.sendForSysid(sysid,
                { setMode: op.args ? op.args.modeNum : 9 });
        } else {
            this.sendForSysid(sysid,
                { user1: [spec[0], this._p2(op), this._p3(op)] });
        }
    }
    ack(sysid) {
        const p = this._pending.get(sysid);
        if (p && p.state !== 'acked') {
            p.state = 'acked';
        }
    }
    tick(nowMs = Date.now()) {
        for (const [sysid, p] of this._pending) {
            if (p.state === 'acked' || p.state === 'timeout') continue;
            if (nowMs < p.deadline) continue;
            if (p.tries >= this.maxRetries + 1) {
                p.state = 'timeout';
                continue;
            }
            p.tries += 1;
            p.deadline = nowMs + this.ackTimeoutMs;
            this.sendForSysid(sysid, p.kind === 'estop'
                ? { setMode: p.modeNum }
                : { user1: [KIND_TO_SUB[p.kind][0], p.p2, p.p3] });
        }
    }
    status() { return this._pending; }
}

module.exports = { CommandBus };
