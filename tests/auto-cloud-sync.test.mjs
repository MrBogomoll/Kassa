import assert from "node:assert/strict";
import test from "node:test";
import { AUTO_SYNC_DELAY_MS, createAutoCloudSync } from "../web/auto-cloud-sync.mjs";

function memoryStorage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
}

function fixture({ storage = memoryStorage(), locks = null, events = null } = {}) {
  let time = 1000, sequence = 0;
  const timers = new Map();
  const f = { calls: [], selected: "google", ready: true, send: () => true };
  f.engine = createAutoCloudSync({
    provider: () => f.selected,
    canSync: () => f.ready,
    sync: async id => { f.calls.push([id, time]); return f.send(); },
    storage, locks, events,
    now: () => time,
    setTimer: (fn, delay) => { timers.set(++sequence, { time: time + delay, fn }); return sequence; },
    clearTimer: key => timers.delete(key)
  });
  f.tick = async delta => {
    const end = time + delta;
    await new Promise(resolve => setImmediate(resolve));
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].time - b[1].time)[0];
      if (!next || next[1].time > end) break;
      const [key, job] = next;
      timers.delete(key);
      time = job.time;
      job.fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    time = end;
  };
  f.timers = timers;
  return f;
}

test("coalesces edits until five seconds after the last change, then goes idle", async () => {
  const f = fixture();
  f.engine.resume();
  assert.equal(f.timers.size, 0);
  f.engine.changed("google");
  await f.tick(4500);
  f.engine.changed("google");
  await f.tick(AUTO_SYNC_DELAY_MS - 1);
  assert.deepEqual(f.calls, []);
  await f.tick(1);
  assert.deepEqual(f.calls, [["google", 10500]]);
  await f.tick(600000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.timers.size, 0);
});

test("manual sync runs now and only acknowledges edits present before it started", async () => {
  const f = fixture();
  let finish;
  f.send = () => new Promise(resolve => { finish = resolve; });
  f.engine.changed("google");
  const manual = f.engine.syncNow("google");
  await f.tick(0);
  assert.deepEqual(f.calls, [["google", 1000]]);
  // A different edit can be committed in the same millisecond.
  f.engine.changed("google");
  await f.tick(8000);
  const alsoManual = f.engine.syncNow("google");
  assert.equal(f.calls.length, 1);
  f.send = () => true;
  finish(true);
  assert.equal(await manual, true);
  assert.equal(await alsoManual, true);
  await f.tick(0);
  assert.deepEqual(f.calls, [["google", 1000], ["google", 9000]]);
  assert.equal(f.timers.size, 0);
});

test("manual refresh cancels the pending timer, including when no edits are queued", async () => {
  const f = fixture();
  f.engine.changed("google");
  assert.equal(await f.engine.syncNow("google"), true);
  await f.tick(10000);
  assert.equal(f.calls.length, 1);
  assert.equal(await f.engine.syncNow("google"), true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.timers.size, 0);
});

test("retains queued work across restart and offline time, only for its own provider", async () => {
  const storage = memoryStorage();
  const first = fixture({ storage });
  first.engine.changed("google");
  first.engine.dispose();
  const f = fixture({ storage });
  f.selected = "yandex";
  f.engine.resume();
  await f.tick(10000);
  f.selected = "google";
  f.ready = false;
  f.engine.resume();
  assert.equal(f.timers.size, 0);
  f.ready = true;
  f.engine.resume(true);
  await f.tick(0);
  assert.deepEqual(f.calls, [["google", 11000]]);
  f.engine.changed("google");
  f.engine.forget("google");
  await f.tick(10000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.timers.size, 0);
});

test("failed or partial uploads back off without busy polling and retry on reconnect", async () => {
  const f = fixture();
  f.send = () => false;
  f.engine.changed("google");
  await f.tick(5000);
  f.engine.resume();
  await f.tick(29999);
  assert.equal(f.calls.length, 1);
  f.send = () => { throw Error("offline"); };
  await f.tick(1);
  await f.tick(35000);
  assert.equal(f.calls.length, 2);
  f.send = () => true;
  f.engine.resume(true);
  await f.tick(0);
  assert.equal(f.calls.length, 3);
  assert.equal(f.timers.size, 0);
});

test("an older window cannot acknowledge another window's later edit", async () => {
  const storage = memoryStorage(), events = new EventTarget();
  const a = fixture({ storage, events }), b = fixture({ storage, events });
  let unlock;
  a.send = () => new Promise(resolve => { unlock = resolve; });
  a.engine.changed("google");
  const manual = a.engine.syncNow("google");
  await a.tick(0);
  b.engine.changed("google");
  unlock(true);
  await manual;
  a.engine.dispose();
  await b.tick(5000);
  assert.equal(b.calls.length, 1);
  assert.equal(b.timers.size, 0);
  b.engine.dispose();
});

test("shared browser locks recheck remote acknowledgements, unavailable locks fall back", async () => {
  const storage = memoryStorage();
  let release;
  const locks = { request: (_, operation) => new Promise(resolve => {
    release = () => resolve(operation());
  }) };
  const a = fixture({ storage, locks }), b = fixture({ storage });
  a.engine.changed("google");
  await a.tick(5000);
  await b.engine.syncNow("google");
  release();
  await a.tick(0);
  assert.equal(a.calls.length, 0);
  assert.equal(a.timers.size, 0);
  const c = fixture({ locks: { request: async () => { throw Error("not supported"); } } });
  c.engine.changed("google");
  await c.tick(5000);
  assert.equal(c.calls.length, 1);
  assert.equal(c.timers.size, 0);
});
