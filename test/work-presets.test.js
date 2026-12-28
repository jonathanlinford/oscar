'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function element() {
  return {
    children: [], dataset: {}, style: {}, events: {},
    classList: { add() {}, toggle() {} },
    appendChild(child) { this.children.push(child); },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
    get firstChild() { return this.children[0]; },
    setAttribute(key, value) { this[key] = value; },
    addEventListener(key, fn) { this.events[key] = fn; },
    querySelector(selector) { return selector === '.modal-close' ? element() : null; },
  };
}

test('work presets and saved rows follow profile and permission changes without deleting rules', async () => {
  const elements = new Map();
  const get = (key) => {
    if (!elements.has(key)) elements.set(key, element());
    return elements.get(key);
  };
  const rules = [
    { id: 'work', cleanup: true, redoOnly: true, domainPattern: 'gitlab.com/*' },
    { id: 'public', cleanup: true, domainPattern: 'example.org/*' },
  ];
  let granted = false;
  let email = 'a@redo.com';
  let signInChanged;
  const event = { addListener() {} };
  const chrome = {
    permissions: {
      contains: async () => granted,
      request: async () => (granted = true),
      remove: async () => { granted = false; return true; },
      onAdded: event, onRemoved: event,
    },
    identity: {
      getProfileUserInfo: async () => ({ email }),
      onSignInChanged: { addListener(fn) { signInChanged = fn; } },
    },
    storage: { sync: { get: async () => ({ rules }) }, onChanged: event },
    runtime: { getURL: (path) => 'chrome-extension://test' + path },
  };
  const window = {
    addEventListener() {},
    OscarTheme: { get: async () => 'system' },
    OscarAnalytics: { load: async () => ({}), computeInsights: () => ({ totalCloses: 0, totalCancels: 0 }) },
  };
  const context = vm.createContext({
    window, self: window, chrome, URL, crypto,
    Image: class { set src(_) { this.onerror(); } },
    document: {
      querySelector: get, getElementById: (id) => get('#' + id), querySelectorAll: () => [],
      createElement: element, createTextNode: (textContent) => ({ textContent }),
    },
  });
  for (const file of ['profile.js', 'options.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), context);
  }
  await new Promise((resolve) => setImmediate(resolve));
  function check(visible) {
    const library = JSON.stringify(get('#library-grid').children);
    assert.equal(library.includes('Redo Engineer'), visible);
    assert.ok(library.includes('Slack message link'));
    assert.deepEqual(get('#rules-list').children.map((row) => row.dataset.index), visible ? ['0', '1'] : ['1']);
    assert.equal(rules.length, 2);
  }
  check(false);
  await get('#check-profile').events.click();
  check(true);
  email = 'a@gmail.com';
  await signInChanged();
  check(false);
  email = 'a@getredo.com';
  await signInChanged();
  check(true);
  await get('#check-profile').events.click();
  check(false);
});
