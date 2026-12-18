// Test double for payslip-job-worker.js: writes an "unprotected" PDF into the run folder the
// parent named, then hangs, so only the parent can clean up.
import fs from 'node:fs';
import path from 'node:path';
import { workerData } from 'node:worker_threads';

const raw = path.join(process.env.DATA_DIR, 'payslips', workerData.runId, 'raw');
fs.mkdirSync(raw, { recursive: true });
fs.writeFileSync(path.join(raw, 'Ann_Smith.pdf'), 'unprotected');
setInterval(() => {}, 1000);
