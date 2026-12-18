import { Worker } from 'node:worker_threads';
import { newRunId, discardRun } from './prepare-payslips.js';

const DEFAULT_WORKER = new URL('./payslip-job-worker.js', import.meta.url);
const DEFAULT_TIMEOUT_MS = 120_000; // 2 minutes

// Run the heavy payslip preparation pipeline off the main thread so long jobs don't block
// the event loop. Resolves with the pipeline outcome; rejects if the worker fails or times out.
//
// worker.terminate() stops the worker's JavaScript without running its `finally` blocks, so the
// raw (unprotected) PDFs and qpdf job files would stay on disk. The parent therefore owns the
// run folder: it mints the run id and, on any failure, waits for the worker to stop and then
// deletes the whole folder itself.
export function runPayslipJob(excelBuffer, zipBuffer, apiKey, { workerUrl = DEFAULT_WORKER, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const runId = newRunId();
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: { excel: excelBuffer, zip: zipBuffer, apiKey, runId }
    });
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.terminate().catch(() => {}).finally(() => {
        try { discardRun(runId); } catch (e) { console.error('Could not remove failed payslip run:', e.message); }
        reject(err);
      });
    };

    const timeout = setTimeout(
      () => fail(new Error('Payslip preparation timed out. Please try a smaller batch.')),
      timeoutMs
    );

    worker.once('message', (msg) => {
      if (msg?.ok) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        return resolve(msg.result);
      }
      fail(new Error(msg?.error || 'Payslip preparation failed.'));
    });
    worker.once('error', (err) => fail(err));
    worker.once('exit', (code) => {
      if (code !== 0) fail(new Error('Payslip preparation worker exited unexpectedly.'));
      else if (!settled) fail(new Error('Payslip preparation worker stopped without a result.'));
    });
  });
}
