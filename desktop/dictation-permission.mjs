import { validSessionId } from "../src/agent-options.mjs";

// Only a click in the local composer can arm the next audio-only request.
export function attachDictation({ contents, ipcMain, trusted, page, now = Date.now }) {
  let grant;
  const clear = () => { grant = undefined; };
  contents.on("did-start-navigation", clear);
  contents.on("render-process-gone", clear);
  contents.on("destroyed", clear);
  contents.on("blur", clear);
  ipcMain.handle("syl:dictation", (event, id, enabled) => {
    if (!trusted(event) || !validSessionId(id)) return false;
    if (enabled === false) {
      if (grant?.id === id) clear();
      return true;
    }
    if (enabled !== true || !contents.isFocused() || contents.mainFrame.url !== page) return false;
    grant = { id, expires: now() + 8000 };
    return true;
  });
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((sender, permission, reply, details) => {
    // Copy code writes sanitized text from the app's own page. Chromium also requires focus.
    if (permission === "clipboard-sanitized-write")
      return reply(sender === contents && details?.isMainFrame === true &&
        details.requestingUrl === page && contents.mainFrame.url === page);
    const allow = Boolean(grant && now() < grant.expires && sender === contents &&
      permission === "media" && details?.isMainFrame === true && details.requestingUrl === page &&
      contents.mainFrame.url === page && contents.isFocused() &&
      (details.securityOrigin === undefined || details.securityOrigin === "file://") &&
      Array.isArray(details.mediaTypes) && details.mediaTypes.length === 1 && details.mediaTypes[0] === "audio");
    if (allow) clear();
    reply(allow);
  });
}
