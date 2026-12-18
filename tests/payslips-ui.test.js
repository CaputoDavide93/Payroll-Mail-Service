import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// Runs public/payslips.js against a tiny fake DOM: no browser, no jsdom.
const SRC = fs.readFileSync(fileURLToPath(new URL('../public/payslips.js', import.meta.url)), 'utf8');

function load() {
  const els = new Map();
  const get = (sel) => {
    if (!els.has(sel)) {
      const handlers = {};
      els.set(sel, {
        handlers, files: [], style: {}, textContent: '', className: '', value: '', disabled: false,
        addEventListener(ev, fn) { handlers[ev] = fn; },
        appendChild() {}, showModal() {}, close() {}
      });
    }
    return els.get(sel);
  };
  const requests = [];
  const ctx = {
    document: { querySelector: get, createElement: () => ({ appendChild() {}, style: {} }) },
    sessionStorage: { getItem: () => '', setItem() {} },
    fetch: async (url, opts) => {
      if (url === '/api/config') return { json: async () => ({ authRequired: false }) };
      requests.push(url);
      return { ok: true, status: 200, json: async () => ({ run_id: 'r1', matched: [], unmatched: [], unmatched_files: [], protect_errors: [], ai_errors: [] }) };
    },
    FormData: class { append() {} },
    alert() {}, confirm: () => true, console
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { get, requests };
}

describe('payslips page: Prepare button', () => {
  it('can be used again after clicking it with a file missing', async () => {
    const { get, requests } = load();
    await new Promise((r) => setImmediate(r)); // let init() settle
    const click = get('#prepareBtn').handlers.click;
    const baseline = requests.length;

    get('#excelFile').files = [];
    get('#zipFile').files = [];
    await click(); // nothing selected: early return
    assert.match(get('#prepareStatus').textContent, /select the Excel/);

    get('#excelFile').files = [{ name: 'e.xlsx' }];
    get('#zipFile').files = [{ name: 'p.zip' }];
    await click();
    assert.ok(requests.slice(baseline).includes('/api/payslips/prepare'), 'second click must send the request');
  });
});
