import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fuzzyMatch, matchAttachments } from '../src/match-attachments.js';

let dir;
const touch = (...names) => names.forEach((n) => fs.writeFileSync(path.join(dir, n), 'x'));

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'match-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('fuzzyMatch matches whole name tokens only', () => {
  it('does not match "Ann Smith" to Joanne_Smith.pdf', () => {
    assert.equal(fuzzyMatch('Ann Smith', ['Joanne_Smith.pdf']), null);
  });

  it('still matches the right file among look-alikes', () => {
    assert.equal(fuzzyMatch('Ann Smith', ['Joanne_Smith.pdf', 'Ann_Smith.pdf']), 'Ann_Smith.pdf');
  });

  it('ignores case, accents, separators and name order', () => {
    assert.equal(fuzzyMatch('José Núñez', ['nunez-jose.pdf']), 'nunez-jose.pdf');
    assert.equal(fuzzyMatch('Ann Smith', ['SMITH.ann.pdf']), 'SMITH.ann.pdf');
  });

  it('leaves several equally good files unmatched instead of picking the shortest', () => {
    assert.equal(fuzzyMatch('Ann Smith', ['Ann_Smith_Nov.pdf', 'Ann_Smith_Dec.pdf']), null);
    assert.equal(fuzzyMatch('Ann Smith', ['Ann_Smith.pdf', 'Ann-Smith.pdf']), null);
  });

  it('accepts one file with extra tokens such as a month', () => {
    assert.equal(fuzzyMatch('Ann Smith', ['Ann_Smith_Nov2026.pdf', 'Bob_Jones.pdf']), 'Ann_Smith_Nov2026.pdf');
  });

  it('does not hand another employee\'s exact file to a shorter name', () => {
    const files = ['Ann_B_Smith.pdf'];
    assert.equal(fuzzyMatch('Ann Smith', files, new Set(), ['Ann Smith', 'Ann B Smith']), null);
    assert.equal(fuzzyMatch('Ann B Smith', files, new Set(), ['Ann Smith', 'Ann B Smith']), 'Ann_B_Smith.pdf');
  });

  it('skips files already used', () => {
    assert.equal(fuzzyMatch('Ann Smith', ['Ann_Smith.pdf'], new Set(['Ann_Smith.pdf'])), null);
  });
});

describe('matchAttachments', () => {
  it('sends Ann and Joanne their own files and flags the rest', async () => {
    touch('Joanne_Smith.pdf', 'Ann_Smith.pdf', 'Zed_Nobody.pdf');
    const out = await matchAttachments([
      { email: 'ann@example.com', name: 'Ann Smith' },
      { email: 'joanne@example.com', name: 'Joanne Smith' },
      { email: 'carl@example.com', name: 'Carl Jones' }
    ], dir);
    assert.deepEqual(out.matched.map((m) => [m.email, m.filename]), [
      ['ann@example.com', 'Ann_Smith.pdf'],
      ['joanne@example.com', 'Joanne_Smith.pdf']
    ]);
    assert.deepEqual(out.unmatched.map((u) => u.email), ['carl@example.com']);
    assert.deepEqual(out.unmatched_files, ['Zed_Nobody.pdf']);
  });

  it('leaves Ann unmatched when only Joanne\'s file exists', async () => {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'match-'));
    fs.writeFileSync(path.join(d2, 'Joanne_Smith.pdf'), 'x');
    const out = await matchAttachments([{ email: 'ann@example.com', name: 'Ann Smith' }], d2);
    assert.deepEqual(out.matched, []);
    assert.deepEqual(out.unmatched.map((u) => u.email), ['ann@example.com']);
    fs.rmSync(d2, { recursive: true, force: true });
  });
});
