import { newerVersion } from "../src/versions.mjs";

export function watchWorkspaceUpdates(inbox, drafts) {
  const path = "/syl-phone/phone-workspace.html";
  if (location.protocol !== "https:" || location.pathname !== path) return;
  const installed = document.querySelector('meta[name="syl-workspace-version"]').content;
  const banner = document.createElement("div");
  banner.id = "workspace-update";
  banner.hidden = true;
  banner.innerHTML = '<strong role="status"></strong><button>Later</button><button>Reload</button><small hidden></small>';
  inbox.querySelector("#results").after(banner);
  const [title, later, reload, note] = banner.children;
  let offered, deferred, pending;

  async function check(apply = false) {
    if (document.hidden || pending) return;
    const controller = new AbortController();
    pending = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    reload.disabled = true;
    try {
      // The trusted gateway serves the runnable page. Do not send its address or a pairing query to GitHub.
      const response = await fetch(path, {
        cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { Range: "bytes=0-1023" }, signal: controller.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) throw new Error();
      const text = (await response.text()).slice(0, 1024);
      if (controller !== pending) return;
      const next = text.match(/<meta name="syl-workspace-version" content="([^"]+)">/)?.[1];
      if (!next) throw new Error();
      if (!newerVersion(next, installed) || next === deferred) {
        banner.hidden = true;
        return;
      }
      if (apply && offered === next && !inbox.hidden && !document.hidden && !document.querySelector("dialog[open]")) {
        if (!drafts.canReload) {
          note.textContent = "Enable recovery in Drafts or finish sending first. Reloading would lose unsaved text or attachments.";
          note.hidden = false;
          return;
        }
        location.reload();
        return;
      }
      if (offered !== next) note.hidden = true;
      offered = next;
      title.textContent = "Syl " + next + " is ready";
      banner.hidden = false;
    } catch {
      if (apply && controller === pending) {
        note.textContent = "Couldn’t confirm this update. Reconnect and try again.";
        note.hidden = false;
      }
    } finally {
      clearTimeout(timer);
      if (controller === pending) {
        pending = undefined;
        reload.disabled = false;
      }
    }
  }
  later.onclick = () => {
    deferred = offered;
    banner.hidden = true;
    pending?.abort();
    pending = undefined;
  };
  reload.onclick = () => check(true);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
  setInterval(() => check(), 60 * 60_000);
  return () => { deferred = undefined; void check(); };
}
