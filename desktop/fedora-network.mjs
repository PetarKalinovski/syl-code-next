export function restrictFedora(webRequest, origin) {
  // Syl Connect opens an SSH channel for each upstream connection. A burst
  // of hundreds of split client modules can exhaust the available channels.
  const active = new Set();
  const queued = new Map();
  function release({ id }) {
    queued.delete(id);
    if (!active.delete(id)) return;
    const [next] = queued;
    if (next) {
      const [key, callback] = next;
      queued.delete(key);
      active.add(key);
      callback({ cancel: false });
    }
  }
  webRequest.onCompleted(release);
  webRequest.onErrorOccurred(release);
  webRequest.onBeforeRequest(({ id, url, resourceType }, callback) => {
    const target = new URL(url);
    const same = target.origin === origin || target.origin === origin.replace("https:", "wss:");
    if (!same && target.protocol !== "data:") return callback({ cancel: true });
    if (resourceType === "script" && same && !active.has(id)) {
      if (active.size >= 4) {
        queued.set(id, callback);
        return;
      }
      active.add(id);
    }
    callback({ cancel: false });
  });
}
