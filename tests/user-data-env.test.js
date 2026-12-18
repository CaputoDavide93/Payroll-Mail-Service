// The EC2 bootstrap writes /opt/payroll-mail/.env from Secrets Manager values. Unquoted, a `$`
// in APP_PASSWORD is expanded by Docker Compose (an unset name becomes ''), which blanks the
// password and turns the login off. This runs the template's env-writer with hostile values.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tpl = fs.readFileSync(path.join(ROOT, 'terraform/user_data.sh.tpl'), 'utf8');
const has = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } };
const haveTools = has('bash', ['--version']) && has('jq', ['--version']);
const haveCompose = has('docker', ['compose', 'version']);

// The block between the markers, with Terraform's `$$` escape resolved to a plain `$`.
const writer = tpl.split('# BEGIN env-writer')[1]?.split('# END env-writer')[0].replaceAll('$$', '$');

function writeEnv(secret) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'userdata-'));
  const script = `set -euo pipefail\nSECRET=$1\n${writer}\n{\n  env_line SMTP_HOST smtp.gmail.com\n  env_line APP_PASSWORD\n  env_line SMTP_PORT 465\n  env_line FROM_NAME "Payroll Team"\n} > "${dir}/.env"\n`;
  const r = spawnSync('bash', ['-c', script, 'x', JSON.stringify(secret)], { encoding: 'utf8' });
  return { dir, r, env: fs.existsSync(path.join(dir, '.env')) ? fs.readFileSync(path.join(dir, '.env'), 'utf8') : '' };
}

// What Docker Compose resolves APP_PASSWORD to, through the same `${APP_PASSWORD:-}` the real file uses.
function composeValue(dir) {
  fs.writeFileSync(path.join(dir, 'compose.yml'), 'services:\n  a:\n    image: x\n    environment:\n      - APP_PASSWORD=${APP_PASSWORD:-}\n');
  const out = execFileSync('docker', ['compose', '-f', path.join(dir, 'compose.yml'), '--env-file', path.join(dir, '.env'), 'config', '--format', 'json'], { encoding: 'utf8' });
  // `compose config` prints every literal `$` as `$$` so its output can be fed back in.
  return JSON.parse(out).services.a.environment.APP_PASSWORD.replaceAll('$$', '$');
}

describe('terraform/user_data.sh.tpl .env writer', { skip: !haveTools && 'bash and jq needed' }, () => {
  it('has the env-writer block and no unquoted heredoc for .env', () => {
    assert.ok(writer && writer.includes('env_line()'));
    assert.doesNotMatch(tpl, /cat > \.env <<EOF/);
  });

  const hostile = ['p$UNSET_REVIEW_SECRET', 'a${HOME}b', "it's", 'with "double"', 'hash # not a comment', ' padded ', 'x=y', '$$', '`id`', '$(id)'];
  for (const pw of hostile) {
    it(`keeps ${JSON.stringify(pw)} intact`, { skip: !haveCompose && 'docker compose needed' }, () => {
      const { dir, r, env } = writeEnv({ APP_PASSWORD: pw });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(composeValue(dir), pw);
      assert.match(env, /^SMTP_HOST='smtp\.gmail\.com'$/m);
      fs.rmSync(dir, { recursive: true, force: true });
    });
  }

  it('single-quotes values and escapes an embedded quote', () => {
    const { dir, r, env } = writeEnv({ APP_PASSWORD: "it's $x", SMTP_PORT: 587 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(env, /^APP_PASSWORD='it\\'s \$x'$/m);
    assert.match(env, /^SMTP_PORT='587'$/m);
    assert.match(env, /^FROM_NAME='Payroll Team'$/m);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a backslash or a line break instead of writing a value Compose would change', () => {
    for (const pw of ['a\\b', 'a\nb', 'tail\\']) {
      const { dir, r } = writeEnv({ APP_PASSWORD: pw });
      assert.notEqual(r.status, 0, JSON.stringify(pw));
      assert.match(r.stderr, /backslash or a line break/);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
