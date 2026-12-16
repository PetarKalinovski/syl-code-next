import { runAgent } from "../src/agents.mjs";

export function attachAgents({ contents, trusted, verify, ipcMain }) {
  const turns = new Map();
  const stop = () => {
    for (const controller of turns.values()) controller.abort();
    turns.clear();
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  contents.on("destroyed", stop);
  contents.on("render-process-gone", stop);
  ipcMain.handle("syl:stop", (event, id) => {
    if (trusted(event)) turns.get(id)?.abort();
  });
  ipcMain.handle("syl:agent", async (event, request) => {
    if (!trusted(event) || request?.machineId !== "local" || !/^(chat|draft)-[0-9]+$/.test(request.id)) {
      return { error: "Choose a chat on this computer." };
    }
    const { id, provider, project, history, text } = request;
    if (turns.has(id)) return { error: "Wait for the current reply or stop it." };
    const controller = new AbortController();
    turns.set(id, controller);
    try {
      const cwd = project === null ? null : await verify(project.root, project.path);
      controller.signal.throwIfAborted();
      const answer = await runAgent({ provider, cwd, history, text, signal: controller.signal });
      controller.signal.throwIfAborted();
      return { answer };
    } catch (error) {
      return { error: controller.signal.aborted ? "Stopped. Your draft is here." : error.message };
    } finally {
      if (turns.get(id) === controller) turns.delete(id);
    }
  });
}
