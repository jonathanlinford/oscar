(() => {
  const emailPermission = { permissions: ['identity.email'] };
  const redoPattern = 'lgtm.redo.builders/mr/*, gitlab.redo.builders/*/-/merge_requests/*, gitlab.com/*/-/merge_requests/*';

  async function hasRedoProfile() {
    try {
      if (!(await chrome.permissions.contains(emailPermission))) return false;
      // ANY includes signed-in profiles with Chrome Sync turned off.
      const { email } = await chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' });
      return typeof email === 'string' && /^[^@\s]+@(?:getredo|redo)\.com$/i.test(email);
    } catch {
      return false;
    }
  }

  function isRedoRule(rule) {
    // Recognize the original, untagged preset as well as edited copies of the new one.
    return rule.cleanup && (rule.redoOnly === true || rule.domainPattern === redoPattern);
  }

  self.OscarProfile = { emailPermission, redoPattern, hasRedoProfile, isRedoRule };
})();
