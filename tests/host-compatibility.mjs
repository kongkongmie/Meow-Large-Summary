import test from 'node:test';
import assert from 'node:assert/strict';
import { combineRequestSignals, withRequestSignal } from '../modules/network.js';

test('WebView cancellation forwards either abort and removes subscriptions after completion', () => {
    const a = new AbortController(), b = new AbortController();
    const reasons = [new Error('host stopped'), new Error('task cancelled')];
    for (const index of [0, 1]) {
        const sources = [new AbortController(), new AbortController()];
        const joined = combineRequestSignals(sources.map(source => source.signal));
        sources[index].abort(reasons[index]);
        assert.equal(joined.signal.reason, reasons[index]);
        joined.dispose();
    }
    const joined = combineRequestSignals([a.signal, b.signal]);
    joined.dispose();
    a.abort(); b.abort();
    assert.equal(joined.signal.aborted, false);
    assert.equal(combineRequestSignals([a.signal]).signal.aborted, true);
});

test('read cancellation does not need AbortSignal.throwIfAborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('already cancelled'));
    await assert.rejects(withRequestSignal(() => assert.fail('must not read'), { signal: controller.signal }), /already cancelled/);
});
