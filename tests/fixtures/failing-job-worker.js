import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const raw = path.join(process.env.DATA_DIR, 'payslips', workerData.runId, 'raw');
fs.mkdirSync(raw, { recursive: true });
fs.writeFileSync(path.join(raw, 'Ann_Smith.pdf'), 'unprotected');
parentPort.postMessage({ ok: false, error: 'boom' });
