import { parentPort, workerData } from 'node:worker_threads';
import { nextMatch, ensureRotationSchedules } from '../simulation.mjs';

try {
  const { room, limit } = workerData;
  ensureRotationSchedules(room);
  while (room.matches.length < limit) {
    const match = nextMatch(room);
    if (!match) break;
    parentPort.postMessage({ match });
  }
  parentPort.postMessage({ done: true, rotationSchedules: room.rotationSchedules, rotationReports: room.rotationReports });
} catch (e) {
  parentPort.postMessage({ error: e.message || String(e) });
}
