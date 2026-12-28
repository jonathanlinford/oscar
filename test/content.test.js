'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { OscarMatching } = require('./helpers');

const source = fs.readFileSync(require.resolve('../content.js'), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function launch(delayMs = 2000) {
  let now = 0;
  let tick;
  let cancel;
  const messages = [];
  const classes = [];
  const rules = [{
    id: 'launch', enabled: true, domainPattern: 'example.com/*',
    textPattern: 'Opening app', textMode: 'substring', delayMs,
  }];
  const location = { href: 'https://example.com/open', hostname: 'example.com' };
  const body = { innerText: 'Opening app', appendChild() {} };
  function element(tag) {
    return {
      style: {}, classList: { add(name) { classes.push(name); } }, appendChild() {}, setAttribute() {},
      attachShadow: () => element('shadow'),
      addEventListener(event, fn) {
        if (tag === 'button' && event === 'click') cancel = fn;
      },
    };
  }
  vm.runInNewContext(source, {
    self: { OscarMatching }, location, Date: { now: () => now },
    chrome: {
      runtime: { sendMessage: (msg) => messages.push(msg) },
      storage: { sync: { get: async () => ({ rules: structuredClone(rules), theme: 'light' }) } },
    },
    document: { body, createElement: element, querySelectorAll: () => [] },
    MutationObserver: class {},
    setTimeout() {},
    setInterval(fn) { tick = fn; return 1; },
    clearInterval() { tick = null; },
  });
  await flush();
  return {
    messages, rules, body, location, classes,
    cancel: () => cancel(),
    async advance() { now += 2000; tick?.(); await flush(); },
  };
}

for (const [reason, change] of [
  ['navigation on the same site', (tab) => { tab.location.href += '/other'; }],
  ['landing text disappears', (tab) => { tab.body.innerText = 'Your inbox'; }],
  ['rule is disabled', (tab) => { tab.rules[0].enabled = false; }],
  ['rule is deleted', (tab) => { tab.rules.pop(); }],
  ['delay is edited', (tab) => { tab.rules[0].delayMs = 5000; }],
]) {
  test('countdown expires without closing after ' + reason, async () => {
    const tab = await launch();
    change(tab);
    await tab.advance();
    assert.equal(tab.messages.at(-1).type, 'MATCH_EXPIRED');
    assert.ok(!tab.messages.some((msg) => ['CLOSE_TAB', 'CANCEL_MATCH'].includes(msg.type)));
  });
}

for (const delay of [0, 2000]) {
  test('unchanged page closes exactly once with delay ' + delay, async () => {
    const tab = await launch(delay);
    await tab.advance();
    await tab.advance();
    const closes = tab.messages.filter((msg) => msg.type === 'CLOSE_TAB');
    assert.equal(closes.length, 1);
    assert.ok(tab.classes.includes('leaving'), 'dismiss the toast even if the tab stays open');
    assert.equal(closes[0].delayMs, delay);
  });
}

test('Cancel during the final storage read wins', async () => {
  const tab = await launch();
  const pending = tab.advance();
  tab.cancel();
  await pending;
  assert.equal(tab.messages.at(-1).type, 'CANCEL_MATCH');
  assert.ok(!tab.messages.some((msg) => msg.type === 'CLOSE_TAB'));
});
