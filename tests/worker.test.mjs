import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { newRoom, start, tick } from '../engine.mjs';

test('simulation worker completes match in separate thread', { timeout: 30000 }, async () => {
  const r = newRoom('WRK', 'worker-seed-v11');
  start(r, 1);
  let now = 1;
  for (let i = 0; i < 50000 && r.phase === 'auction'; i++) { now += 0.7; tick(r, now); }
  const worker = new Worker(new URL('../workers/simulation-worker.mjs', import.meta.url), { workerData: { room: r, limit: 1 } });
  const msgs = [];
  try {
    await new Promise((resolve, reject) => {
      worker.on('message', m => {
        if (m.error) reject(Error(m.error));
        else if (m.done) resolve();
        else if (m.match) msgs.push(m.match);
      });
      worker.on('error', reject);
      worker.on('exit', c => { if (c) reject(Error('Worker exited ' + c)); });
    });
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].id, 0);
    assert.ok(msgs[0].innings.every(x => x.events.length > 0));
  } finally {
    await worker.terminate();
  }
});
