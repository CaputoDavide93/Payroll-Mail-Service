import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLoopbackHost, assertSafeBind } from '../src/bind-guard.js';

describe('isLoopbackHost', () => {
  it('accepts loopback spellings', () => {
    for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1']) assert.equal(isLoopbackHost(h), true, h);
  });
  it('rejects everything reachable from the network', () => {
    for (const h of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.1', 'example.com', '', undefined]) assert.equal(isLoopbackHost(h), false, String(h));
  });
});

describe('assertSafeBind', () => {
  it('refuses a blank password off loopback', () => {
    assert.throws(() => assertSafeBind('0.0.0.0', ''), /APP_PASSWORD is blank/);
  });
  it('allows a blank password on loopback and any bind with a password', () => {
    assert.doesNotThrow(() => assertSafeBind('127.0.0.1', ''));
    assert.doesNotThrow(() => assertSafeBind('0.0.0.0', 'secret'));
  });
});
