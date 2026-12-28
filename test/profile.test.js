'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const source = (name) => fs.readFileSync(require.resolve('../' + name), 'utf8');
const gitlab = 'https://gitlab.com/team/app/-/merge_requests/1';
const internal = 'https://gitlab.redo.builders/team/app/-/merge_requests/1';
const lgtm = 'https://lgtm.redo.builders/mr/123/1';
const wildcard = { cleanup: true, closeMerged: true, closeDuplicates: true, domainPattern: '*' };

function setup(email, granted = true) {
  const requests = [];
  const removed = [];
  const lookups = [];
  const settings = { email, granted, rules: [wildcard], tabs: [] };
  let alarm;
  const chrome = {
    runtime: { onMessage: { addListener() {} } },
    alarms: { onAlarm: { addListener(fn) { alarm = fn; } }, get: async () => ({}) },
    permissions: { contains: async ({ permissions }) =>
      permissions.length === 1 && permissions[0] === 'identity.email' && settings.granted },
    identity: {
      async getProfileUserInfo({ accountStatus }) {
        lookups.push(accountStatus);
        if (settings.error) throw new Error('Unavailable');
        return { email: settings.email };
      },
    },
    storage: { sync: { get: async () => ({ rules: settings.rules }) } },
    tabs: {
      query: async () => [...settings.tabs],
      get: async (id) => settings.tabs.find((tab) => tab.id === id),
      remove: async (id) => { removed.push(id); },
    },
  };
  const context = vm.createContext({
    self: {}, chrome, URL, AbortSignal, console,
    importScripts(...files) {
      for (const file of files) vm.runInContext(source(file), context);
    },
    async fetch(url) {
      requests.push(url);
      settings.onFetch?.();
      return { ok: true, json: async () => ({ state: 'merged' }) };
    },
  });
  vm.runInContext(source('background.js'), context);
  async function run(...urls) {
    settings.tabs = urls.map((url, id) => ({ id, url, status: 'complete', windowId: 1, lastAccessed: id }));
    await alarm({ name: 'cleanup' });
  }
  return { profile: context.self.OscarProfile, settings, requests, removed, lookups, run };
}

test('only exact primary work domains qualify with or without Chrome Sync', async () => {
  for (const email of ['a@redo.com', 'test+work@GETREDO.COM']) {
    const { profile, lookups } = setup(email);
    assert.equal(await profile.hasRedoProfile(), true);
    assert.deepEqual(lookups, ['ANY']);
  }
  for (const email of ['', undefined, '@redo.com', 't@sub.redo.com', 't@notredo.com',
    't@redo.com.fake', 't@other@getredo.com', 't@gmail.com']) {
    assert.equal(await setup(email).profile.hasRedoProfile(), false);
  }
});

test('no permission or a failed lookup keeps protected sites off', async () => {
  const env = setup('user@getredo.com', false);
  await env.run(lgtm, internal);
  assert.deepEqual(env.lookups, []);
  env.settings.granted = true;
  env.settings.error = true;
  await env.run(lgtm, internal);
  assert.deepEqual(env.requests, []);
  assert.deepEqual(env.removed, []);
});

test('wildcards protect both Redo hosts while public duplicates and GitLab still work', async () => {
  const env = setup('user@gmail.com');
  const doc = 'https://example.com/doc';
  await env.run(lgtm, lgtm, internal, internal, gitlab, doc, doc, internal.replace('builders', 'builders.'));
  assert.deepEqual(env.requests, ['https://gitlab.com/api/v4/projects/team%2Fapp/merge_requests/1']);
  assert.deepEqual(env.removed, [5, 4]);
});

test('signed-out users can still run a generic self-hosted GitLab rule', async () => {
  const env = setup('', false);
  await env.run(gitlab.replace('gitlab.com', 'gitlab.example.org'));
  assert.deepEqual(env.removed, [0]);
  assert.deepEqual(env.lookups, []);
});

test('saved, edited and legacy Redo presets stay inactive even on GitLab.com', async () => {
  const env = setup('user@redo.com');
  const legacy = { ...wildcard, domainPattern: env.profile.redoPattern };
  const edited = { ...wildcard, redoOnly: true, domainPattern: 'gitlab.com/*' };
  env.settings.rules = [legacy, edited];
  assert.ok(env.settings.rules.every(env.profile.isRedoRule));
  env.settings.email = '';
  await env.run(gitlab, gitlab, lgtm, internal);
  assert.deepEqual(env.requests, []);
  assert.deepEqual(env.removed, []);
  env.settings.email = 'user@getredo.com';
  await env.run(lgtm, internal, gitlab);
  assert.equal(env.requests.length, 3);
  assert.deepEqual(env.removed, [2, 1, 0]);
});

test('signing out during a status request stops the close and further Redo calls', async () => {
  const env = setup('user@redo.com');
  env.settings.onFetch = () => { env.settings.email = ''; };
  await env.run(internal, lgtm);
  assert.equal(env.requests.length, 1);
  assert.deepEqual(env.removed, []);
});
