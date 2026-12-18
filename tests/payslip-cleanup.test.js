import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));

let pp;
let job;
before(async () => {
  pp = await import('../src/prepare-payslips.js');
  job = await import('../src/run-payslip-job.js');
});

const fixture = (n) => new URL(`./fixtures/${n}`, import.meta.url);
const runDirs = () => (fs.existsSync(pp.PAYSLIPS_DIR) ? fs.readdirSync(pp.PAYSLIPS_DIR) : []);

describe('parent-owned cleanup of a payslip job', () => {
  it('deletes the raw PDFs when the job times out and the worker is terminated', async () => {
    await assert.rejects(
      () => job.runPayslipJob(Buffer.from('x'), Buffer.from('y'), '', { workerUrl: fixture('hanging-job-worker.js'), timeoutMs: 600 }),
      /timed out/
    );
    assert.deepEqual(runDirs(), []);
  });

  it('deletes the raw PDFs when the worker reports a failure', async () => {
    await assert.rejects(
      () => job.runPayslipJob(Buffer.from('x'), Buffer.from('y'), '', { workerUrl: fixture('failing-job-worker.js'), timeoutMs: 5000 }),
      /boom/
    );
    assert.deepEqual(runDirs(), []);
  });
});

describe('startup recovery', () => {
  it('removes raw and jobs folders and runs that never finished, and keeps finished runs', () => {
    const base = pp.PAYSLIPS_DIR;
    const mk = (run, ...parts) => { const d = path.join(base, run, ...parts); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f'), 'x'); };
    // finished run that still has a stray raw folder and job file
    mk('finishedrun', 'protected'); mk('finishedrun', 'raw'); mk('finishedrun', 'jobs');
    fs.writeFileSync(path.join(base, 'finishedrun', 'results.json'), '{}');
    // run killed before results.json was written
    mk('killedrun', 'raw'); mk('killedrun', 'protected');

    assert.ok(pp.purgeLeftovers() >= 3);

    assert.ok(fs.existsSync(path.join(base, 'finishedrun', 'protected', 'f')), 'protected PDFs survive');
    assert.equal(fs.existsSync(path.join(base, 'finishedrun', 'raw')), false);
    assert.equal(fs.existsSync(path.join(base, 'finishedrun', 'jobs')), false);
    assert.equal(fs.existsSync(path.join(base, 'killedrun')), false);
  });

  it('sweeps qpdf job files older versions left in the temp folder', () => {
    const stale = path.join(os.tmpdir(), `qpdf-${'a1'.repeat(12)}.json`);
    const other = path.join(os.tmpdir(), 'qpdf-notours.json');
    fs.writeFileSync(stale, '{}'); fs.writeFileSync(other, '{}');
    pp.purgeLeftovers();
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(other), true);
    fs.rmSync(other, { force: true });
  });
});
