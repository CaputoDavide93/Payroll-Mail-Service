import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-'));
delete process.env.SMTP_HOST_ALLOWLIST;

let db, settings, campaigns, worker, mailer;
before(async () => {
  db = (await import('../src/db.js')).default;
  settings = await import('../src/settings.js');
  campaigns = await import('../src/campaigns.js');
  worker = await import('../src/worker.js');
  mailer = await import('../src/mailer.js');
});

const statuses = (id) => db.prepare('SELECT status FROM recipients WHERE campaign_id = ? ORDER BY id').all(id).map((r) => r.status);
const campaignRow = (id) => db.prepare('SELECT status, next_batch_at FROM campaigns WHERE id = ?').get(id);

function makeCampaign(n = 2) {
  return campaigns.createCampaign(
    { name: 'T', subject: 's', body: 'b', from_name: '', from_email: '', attachment_path: null, attachment_name: null,
      batch_size: 10, batch_interval_seconds: 60, scheduled_start: null, status: 'running' },
    Array.from({ length: n }, (_, i) => ({ email: `r${i}@example.com`, name: `R${i}` }))
  );
}

describe('worker when the SMTP transport cannot be built', () => {
  beforeEach(() => {
    delete process.env.SMTP_HOST_ALLOWLIST;
    db.exec('DELETE FROM campaigns');
    settings.updateSettings({ smtp_host: 'smtp.gmail.com', smtp_user: 'a@example.com', smtp_pass: 'pw', from_email: 'a@example.com' });
  });

  it('claims nothing, does not complete the campaign, and backs off', async () => {
    const id = makeCampaign(2);
    process.env.SMTP_HOST_ALLOWLIST = 'smtp-relay.gmail.com'; // saved host is no longer allowed
    await worker.tick();
    assert.deepEqual(statuses(id), ['pending', 'pending']);
    const c = campaignRow(id);
    assert.equal(c.status, 'running');
    assert.ok(c.next_batch_at, 'next attempt is scheduled');

    await worker.tick(); // the next tick must not see an empty queue and complete it
    assert.deepEqual(statuses(id), ['pending', 'pending']);
    assert.equal(campaignRow(id).status, 'running');
  });

  it('does not complete a campaign that still has pending recipients', async () => {
    const id = makeCampaign(1);
    db.prepare("UPDATE recipients SET status='sending' WHERE campaign_id = ?").run(id);
    await worker.tick();
    assert.notEqual(campaignRow(id).status, 'completed');
  });
});

describe('mailer transport', () => {
  it('requires TLS on a STARTTLS port and uses implicit TLS on 465', () => {
    settings.updateSettings({ smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_user: 'a@example.com', smtp_pass: 'pw' });
    const starttls = mailer.buildTransport();
    assert.equal(starttls.options.secure, false);
    assert.equal(starttls.options.requireTLS, true);
    starttls.close();

    settings.updateSettings({ smtp_port: 465 });
    const implicit = mailer.buildTransport();
    assert.equal(implicit.options.secure, true);
    assert.notEqual(implicit.options.requireTLS, true);
    implicit.close();
  });
});
