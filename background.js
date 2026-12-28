importScripts('analytics.js', 'action-presenter.js');
const Analytics = self.OscarAnalytics;
const { markTabClosing, resetTab } = self.OscarActionPresenter;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) return;

  if (msg.type === 'MATCH_PENDING') {
    markTabClosing(chrome.action, tabId, msg.ruleName);
    return;
  }

  if (msg.type === 'MATCH_TICK') {
    const text = msg.seconds > 0 ? String(msg.seconds) : '';
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    return;
  }

  if (msg.type === 'MATCH_EXPIRED') {
    resetTab(chrome.action, tabId);
    return;
  }

  if (msg.type === 'CANCEL_MATCH') {
    console.log('Oscar: cancelled by user');
    resetTab(chrome.action, tabId);
    Analytics.recordCancel({ ruleId: msg.ruleId, ruleName: msg.ruleName })
      .catch((err) => console.warn('Oscar: could not save cancellation', err));
    return;
  }

  if (msg.type === 'CLOSE_TAB') {
    chrome.tabs.remove(tabId).then(
      async () => {
        try {
          await Analytics.recordClose({
            url: sender.tab.url,
            ruleId: msg.ruleId,
            ruleName: msg.ruleName,
            delayMs: msg.delayMs,
          });
        } catch (err) {
          console.warn('Oscar: could not save close', err);
        }
        sendResponse({ ok: true });
      },
      (err) => {
        resetTab(chrome.action, tabId);
        console.warn('Oscar: close failed', err);
        sendResponse({ ok: false, error: String(err) });
      },
    );
    return true;
  }
});

importScripts('matching.js', 'profile.js');
const { hasRedoProfile, isRedoRule } = self.OscarProfile;
const { cleanupTarget } = self.OscarMatching;

async function isClosedOrMerged(api) {
  try {
    const response = await fetch(api, {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return false;
    const { state } = await response.json();
    return state === 'merged' || state === 'closed';
  } catch (error) {
    console.warn('Oscar: merge request check failed', error);
  }
  return false;
}

async function cleanupTabs() {
  const { rules = [] } = await chrome.storage.sync.get('rules');
  const cleanupRules = rules.filter((rule) => rule.cleanup && rule.enabled !== false && rule.domainPattern);
  if (!cleanupRules.length) return;

  const allowRedo = await hasRedoProfile();
  const eligible = cleanupRules.filter((rule) => allowRedo || !isRedoRule(rule));
  if (!eligible.length) return;

  const tabs = await chrome.tabs.query({});
  tabs.sort((a, b) => Number(b.active) - Number(a.active) || b.lastAccessed - a.lastAccessed);
  const keepers = new Map();
  const checks = new Map();
  for (const tab of tabs) {
    if (tab.pendingUrl || tab.status !== 'complete') continue;
    const target = cleanupTarget(tab.url, allowRedo);
    if (!target) continue;
    const matches = eligible.filter((rule) =>
      rule.domainPattern.split(',').some((pattern) => self.OscarMatching.hostMatches(pattern.trim(), tab.url)),
    );
    const closeDuplicates = matches.some((rule) => rule.closeDuplicates);
    const closeMerged = matches.some((rule) => rule.closeMerged);
    if (!closeDuplicates && !closeMerged) continue;
    // A public rule can still match a protected host via a wildcard. Conversely,
    // the preset can apply to a public GitLab URL. Protect both paths.
    const restricted = target.redoSite || matches.some(isRedoRule);
    const group = tab.windowId + ':' + target.key;
    const keeper = keepers.get(group);
    if (!keeper) keepers.set(group, tab);
    if (tab.pinned || tab.audible) continue;

    if (closeMerged && target.api && !checks.has(target.api)) {
      if (restricted && !(await hasRedoProfile())) continue;
      checks.set(target.api, await isClosedOrMerged(target.api));
    }
    const finished = closeMerged && checks.get(target.api);
    if (!finished) {
      if (!closeDuplicates || !keeper) continue;
      const live = await chrome.tabs.get(keeper.id).catch(() => null);
      if (!live || live.pendingUrl || live.windowId !== tab.windowId ||
          cleanupTarget(live.url, allowRedo)?.key !== target.key) continue;
    }
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current && current.url === tab.url && current.windowId === tab.windowId &&
        !current.pendingUrl && !current.pinned && !current.audible &&
        (finished || !current.active)) {
      if (restricted && !(await hasRedoProfile())) continue;
      await chrome.tabs.remove(tab.id).catch((error) => console.warn('Oscar: cleanup failed', error));
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'cleanup') return cleanupTabs().catch(console.warn);
});
chrome.alarms.get('cleanup').then((alarm) => {
  if (!alarm) chrome.alarms.create('cleanup', { periodInMinutes: 5 });
});
