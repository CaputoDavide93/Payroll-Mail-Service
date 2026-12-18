// DRY_RUN=true renders and logs every message and sends nothing: no SMTP settings are
// needed, no socket is opened, and a payslip PDF survives being "sent".
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dry-run-'));
process.env.DRY_RUN = 'true';
process.env.PAYSLIP_DELETE_AFTER_SEND = 'true';

let db, settings, campaigns, worker, mailer;
const logs = [];
const realLog = console.log;
before(async () => {
  db = (await import('../src/db.js')).default;
  settings = await import('../src/settings.js');
  campaigns = await import('../src/campaigns.js');
  worker = await import('../src/worker.js');
  mailer = await import('../src/mailer.js');
});
after(() => { console.log = realLog; delete process.env.DRY_RUN; });

describe('dry run', () => {
  it('reports itself as configured with no SMTP settings, and as a dry run', () => {
    const s = settings.getPublicSettings();
    assert.equal(s.dry_run, true);
    assert.equal(s.configured, true);
    assert.equal(s.smtp_pass_set, false);
  });

  it('builds a transport that cannot reach the network', () => {
    const t = mailer.buildTransport();
    assert.equal(t.transporter.name, 'JSONTransport');
    t.close();
  });

  it('sends a campaign to nobody, marks it sent and keeps the attachment', async () => {
    const pdf = path.join(process.env.DATA_DIR, 'payslip.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4 dummy');
    const id = campaigns.createCampaign(
      { name: 'T', subject: 'Hello {name}', body: 'b', from_name: '', from_email: '', attachment_path: null, attachment_name: null,
        batch_size: 10, batch_interval_seconds: 60, scheduled_start: null, status: 'running' },
      [{ email: 'a@example.com', name: 'Ann', attachment_path: pdf }]
    );
    console.log = (...a) => { logs.push(a.join(' ')); };
    await worker.tick();
    console.log = realLog;

    const rows = db.prepare('SELECT status, error FROM recipients WHERE campaign_id = ?').all(id);
    assert.deepEqual(rows, [{ status: 'sent', error: null }]);
    assert.ok(fs.existsSync(pdf), 'a dry run must not delete the payslip');
    assert.ok(logs.some((l) => l.includes('[dry-run]') && l.includes('Hello Ann')), logs.join('\n'));
  });

  it('the settings test email succeeds without a server', async () => {
    await mailer.sendTest('a@example.com');
  });
});
