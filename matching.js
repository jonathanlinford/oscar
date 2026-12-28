(() => {
  function globToRegex(pattern) {
    const escaped = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + escaped + '$', 'i');
  }

  // Treat `www.` as noise. `www.google.com/*` and `google.com/*` should both
  // match `www.google.com` and `google.com`. Strip it from the pattern's
  // leading host part and from the URL's hostname before comparing.
  function stripWww(host) {
    return host.startsWith('www.') ? host.slice(4) : host;
  }

  function normalizePattern(pattern) {
    const str = String(pattern);
    const slashIdx = str.indexOf('/');
    const host = slashIdx === -1 ? str : str.slice(0, slashIdx);
    const rest = slashIdx === -1 ? '' : str.slice(slashIdx);
    return stripWww(host) + rest;
  }

  function hostMatches(pattern, url) {
    if (!pattern) return false;
    try {
      const u = new URL(url);
      const host = stripWww(u.hostname);
      const hostPath = host + u.pathname;
      const regex = globToRegex(normalizePattern(pattern));
      return regex.test(hostPath) || regex.test(host);
    } catch {
      return false;
    }
  }

  function textMatches(pattern, mode, text) {
    if (!pattern) return true;
    if (mode === 'regex') {
      try {
        return new RegExp(pattern, 'i').test(text);
      } catch {
        return false;
      }
    }
    return String(text).toLowerCase().includes(String(pattern).toLowerCase());
  }

  // Derive a rule domain pattern from a page URL, e.g.
  // `https://app.slack.com/client/T0` -> `app.slack.com/*`. Returns null for
  // anything that is not an http(s) URL with a hostname (chrome://,
  // chrome-extension://, about:blank, file://) because content scripts never
  // run there, so a rule built from it could never fire.
  function patternFromUrl(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (!u.hostname) return null;
      return u.hostname + '/*';
    } catch {
      return null;
    }
  }

  function createRuleDraft(domainPattern = '') {
    return {
      id: crypto.randomUUID(),
      domainPattern,
      textPattern: '',
      textMode: 'substring',
      delayMs: 2000,
      enabled: false,
    };
  }

  const api = { createRuleDraft, globToRegex, hostMatches, textMatches, patternFromUrl };

  if (typeof self !== 'undefined') self.OscarMatching = api;
  if (typeof window !== 'undefined') window.OscarMatching = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

self.OscarMatching.cleanupTarget = function cleanupTarget(url, allowRedo = false) {
  if (!url || !/^https?:\/\//.test(url)) return;
  const { origin, pathname, hostname } = new URL(url);
  const site = hostname.replace(/\.$/, '');
  const redoSite = site === 'lgtm.redo.builders' || site === 'gitlab.redo.builders';
  if (redoSite && !allowRedo) return;
  if (origin === 'https://lgtm.redo.builders') {
    const review = pathname.match(/^\/mr\/(\d+)\/(\d+)(?:\/diffs?)?\/?$/);
    if (!review) return { key: url, redoSite };
    const [, project, number] = review;
    return {
      redoSite,
      key: origin + '/mr/' + project + '/' + number,
      api: 'https://gitlab.com/api/v4/projects/' + project + '/merge_requests/' + number,
    };
  }
  const match = pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/diffs?)?\/?$/);
  if (!match) return { key: url, redoSite };

  const [, project, number] = match;
  const key = origin + '/' + project + '/-/merge_requests/' + number;
  if (!origin.startsWith('https://')) return { key, redoSite };
  const path = project.split("/").join("%2F");
  return { key, redoSite, api: origin + '/api/v4/projects/' + path + '/merge_requests/' + number };
};
