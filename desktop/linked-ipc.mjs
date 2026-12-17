import { joinChat } from "../src/next-client.mjs";

export function attachLinkedChats({ contents, trusted, ipcMain, request }) {
  const connections = new Map();
  const unavailable = { error: "ended" };
  function clear() {
    for (const connection of connections.values()) {
      if (connection.client) void connection.client.leave();
      else connection.controller.abort();
    }
    connections.clear();
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) clear();
  });
  contents.on("render-process-gone", clear);
  contents.once("destroyed", clear);

  ipcMain.handle("syl:linked", async (event, action, ref, input) => {
    if (!trusted(event)) return unavailable;
    if (action === "join") {
      if (connections.size >= 8) return { error: "limit" };
      const id = crypto.randomUUID();
      const connection = { controller: new AbortController() };
      connections.set(id, connection);
      const client = await joinChat(ref, request, connection.controller.signal);
      if (client.error || !connections.has(id)) {
        connections.delete(id);
        return client.error ? client : unavailable;
      }
      connection.client = client;
      return { id, view: client.view, label: client.label };
    }
    const client = connections.get(ref)?.client;
    if (!client) return unavailable;
    if (action === "leave") {
      connections.delete(ref);
      void client.leave();
      return {};
    }
    if (action !== "read" && action !== "reply") return unavailable;
    const result = await client[action](input);
    if (result.error === "ended") connections.delete(ref);
    return connections.has(ref) ? result : unavailable;
  });
}
