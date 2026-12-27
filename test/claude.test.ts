import { failure, home, reply } from './helpers.ts';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
const { Claude, Halted, lostPictures, obj, PlanLimit, str } = await import('../src/claude.ts');
const { Log } = await import('../src/log.ts');

const file = join(home, 'x.jpg'); writeFileSync(file, 'picture');
let n = 0;
function ask(replies: string[], pictures = true) {
  const sent: string[] = [], waits: number[] = [];
  const c = new Claude(new Log('test', true), async (_, m) => { sent.push(m); const r = replies[sent.length - 1]; return r.startsWith('{') ? { stdout: r, stderr: '', code: 0 } : { stdout: '', stderr: r, code: 1 }; }, async (ms) => { waits.push(ms); });
  const q = { name: 'q', model: 'opus', effort: 'low' as const, system: 's', text: `question ${++n}`, pictures: pictures ? [{ code: 'ACD', file }, { code: 'EFG', file }] : [], schema: obj({ a: str }) };
  return { c, sent, waits, go: () => c.ask<{ a: string }>(q) };
}
const good = reply({ codes_seen: ['ACD', 'EFG'], a: 'yes' }), short = reply({ codes_seen: ['ACD'], a: 'yes' });

test('a finished answer is reused, not asked for again', async () => { const x = ask([good]); await x.go(); assert.equal((await x.go()).a, 'yes'); assert.equal(x.sent.length, 1); assert.equal(x.c.used.cached, 1); });
test('a photo that did not arrive fails the call after two more tries', async () => { const x = ask([short, short, short]); await assert.rejects(x.go, /1 of 2 photos did not reach Claude \(EFG\)/); assert.equal(x.sent.length, 3); });
test('a photo that arrives the second time is fine', async () => { const x = ask([short, good]); assert.equal((await x.go()).a, 'yes'); });
test('an answer that is not JSON gets one more try', async () => { const x = ask([JSON.stringify({ type: 'result', is_error: false, result: 'Sorry' }), good]); assert.equal((await x.go()).a, 'yes'); });
test('an overloaded service is retried with growing waits, then stops', async () => { const x = ask([failure('API Error: 529 Overloaded'), failure('API Error: 529 Overloaded'), failure('API Error: 529 Overloaded')]); await assert.rejects(x.go, /529/); assert.deepEqual(x.waits, [5000, 15000]); });
test('a timeout is retried', async () => { const x = ask(['timed out', good]); assert.equal((await x.go()).a, 'yes'); });
test('the plan limit pauses at once', async () => { const x = ask([failure("You've reached your usage limit. Resets 3pm")]); await assert.rejects(x.go, PlanLimit); assert.equal(x.sent.length, 1); });
test('anything else stops at once', async () => { const x = ask([failure('Invalid model name')]); await assert.rejects(x.go, /Invalid model/); assert.equal(x.sent.length, 1); });
test('a call told to stop is not tried again, and one with a folder of its own is kept there', async () => {
  const stop = new AbortController(); let sent = 0; const c = new Claude(new Log('test', true), async (_, __, signal) => { sent++; if (sent > 1) return { stdout: good, stderr: '', code: 0 }; stop.abort(); assert.ok(signal!.aborted); return { stdout: '', stderr: 'timed out', code: 1 }; });
  const q = { name: 'q', model: 'opus', effort: 'low' as const, system: '', text: 'stopped', schema: obj({ a: str }), folder: join(home, 'own') }; await assert.rejects(c.ask({ ...q, signal: stop.signal }), Halted); assert.equal(sent, 1);
  await c.ask(q); assert.equal(sent, 2); assert.ok(readdirSync(join(home, 'own')).some((f) => f.endsWith('.json')));
});
test('too many bytes are refused before sending', async () => { const big = join(home, 'big.jpg'); writeFileSync(big, Buffer.alloc(16_000_000)); const x = ask([good]); await assert.rejects(x.c.ask({ name: 'q', model: 'opus', effort: 'low', system: '', text: '', pictures: [{ code: 'ACD', file: big }], schema: obj({ a: str }) }), /over the 15 MB limit/); assert.equal(x.sent.length, 0); });
test('only a few calls run at once', async () => {
  let now = 0, most = 0;
  const c = new Claude(new Log('test', true), async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return { stdout: reply({ a: 'x' }), stderr: '', code: 0 }; });
  await Promise.all(Array.from({ length: 20 }, (_, i) => c.ask({ name: `p${i}`, model: 'opus', effort: 'low', system: '', text: `parallel ${i}`, schema: obj({ a: str }) })));
  assert.equal(most, 6);
});
test('a misread code is not a lost photo, but a short list is', () => {
  const sent = ['JWH', 'HKK', 'HNQ', 'CFY', 'DGC', 'DAQ'];
  assert.deepEqual(lostPictures(sent, ['JWH', 'HKK', 'HKK', 'CFY', 'DGC', 'DAQ']), []); // seen on the first full run
  assert.deepEqual(lostPictures(sent, ['JWH', 'HKK', 'CFY', 'DGC', 'DAQ']), ['HNQ']);
  assert.deepEqual(lostPictures(sent, ['JWH', 'HKK', 'HKK', 'CFY', 'DGC', 'DGC']), ['HNQ', 'DAQ']);
  const many = Array.from({ length: 250 }, (_, i) => `c${i}`);
  assert.deepEqual(lostPictures(many, many.slice(3)), []); assert.equal(lostPictures(many, many.slice(74)).length, 74);
});
