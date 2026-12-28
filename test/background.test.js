'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const source = fs.readFileSync(require.resolve('../background.js'), 'utf8');

function worker({ remove, recordClose }) {
  let listener;
  const resets = [];
  vm.runInNewContext(source, {
    importScripts() {},
    console: { warn() {} },
    chrome: {
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      tabs: { remove },
      alarms: { onAlarm: { addListener() {} }, get: async () => ({}) },
    },
    self: {
      OscarProfile: {},
      OscarMatching: {},
      OscarAnalytics: { recordClose },
      OscarActionPresenter: { resetTab: (_, id) => resets.push(id) },
    },
  });
  const sender = { tab: { id: 42, url: 'https://example.com/launch' } };
  const msg = { type: 'CLOSE_TAB', ruleId: 'launch', ruleName: 'example.com', delayMs: 1500 };
  const reply = new Promise((resolve) => {
    assert.equal(listener(msg, sender, resolve), true);
  });
  return { reply, resets };
}

test('record a close with its delay only after Chrome removes the tab', async () => {
  const calls = [];
  const { reply, resets } = worker({
    remove: async (id) => { calls.push(id); },
    recordClose: async (entry) => { calls.push({ ...entry }); },
  });
  assert.equal((await reply).ok, true);
  assert.deepEqual(calls, [42, {
    url: 'https://example.com/launch', ruleId: 'launch', ruleName: 'example.com', delayMs: 1500,
  }]);
  assert.deepEqual(resets, []);
});

test('a failed close clears the badge without adding to stats', async () => {
  let recorded = false;
  const { reply, resets } = worker({
    remove: async () => { throw new Error('Tab unavailable'); },
    recordClose: async () => { recorded = true; },
  });
  assert.equal((await reply).ok, false);
  assert.equal(recorded, false);
  assert.deepEqual(resets, [42]);
});

test('storage failure does not turn a successful close into a failed one', async () => {
  const { reply, resets } = worker({
    remove: async () => {},
    recordClose: async () => { throw new Error('Storage unavailable'); },
  });
  assert.equal((await reply).ok, true);
  assert.deepEqual(resets, []);
});
