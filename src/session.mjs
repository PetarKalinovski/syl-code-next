import { createSidebar, listChats, reopenChat, settleChat } from "./chats.mjs";
import { resolveChatDestination } from "./destination.mjs";
import { encodeHandoff } from "./handoff.mjs";

function draftKey(ref) {
  return ref == null ? null : JSON.stringify([ref.machineId, ref.id]);
}

function chatIndex(sidebar, ref) {
  if (typeof ref.id !== "string" || !ref.id.trim()) return -1;
  const matches = ({ chat }) => chat.machineId === ref.machineId && chat.id === ref.id;
  const index = sidebar.findIndex(matches);
  return index === sidebar.findLastIndex(matches) ? index : -1;
}

export function createSession({ machines, chats, localMachineId }) {
  let sidebar = createSidebar(chats);
  const drafts = new Map();
  // An agent that was stopped with its chat can still answer to the ID, so no other chat gets it.
  const removed = new Set();

  function newId(machineId) {
    const ids = new Set(sidebar.map(({ chat }) => chat.id));
    let serial = 0;
    let id;
    do {
      id = `chat-${++serial}`;
    } while (ids.has(id) || removed.has(id) || drafts.has(draftKey({ machineId, id })));
    return id;
  }

  return {
    snapshot() {
      return sidebar.map(({ chat, settled }) => ({
        chat,
        settled,
        draft: drafts.get(draftKey(chat)) ?? "",
      }));
    },
    list() {
      return listChats(sidebar);
    },
    settle(ref) {
      sidebar = settleChat(sidebar, ref);
    },
    reopen(ref) {
      sidebar = reopenChat(sidebar, ref);
    },
    remove(ref) {
      const index = chatIndex(sidebar, ref);
      drafts.delete(draftKey(ref));
      if (index < 0) return false;
      sidebar = sidebar.toSpliced(index, 1);
      removed.add(ref.id);
      return true;
    },
    draft(ref) {
      return drafts.get(draftKey(ref)) ?? "";
    },
    setDraft(ref, text) {
      if (text) drafts.set(draftKey(ref), text);
      else drafts.delete(draftKey(ref));
    },
    machines() {
      return machines;
    },
    setOnline(machineId, online) {
      machines = machines.map((machine) =>
        machine.id === machineId ? { ...machine, online } : machine,
      );
    },
    changeProject(ref, project) {
      const index = ref == null ? -1 : chatIndex(sidebar, ref);
      if (index < 0) return { ok: false, error: "Select a chat to change its project." };
      const previous = sidebar[index].chat;
      const destination = resolveChatDestination({
        machines,
        selection: { machineId: previous.machineId, source: "user" },
        project,
      });
      if (!destination.ok) return destination;
      if (project !== null && (typeof project?.name !== "string" || !project.name.trim())) {
        return { ok: false, error: "Choose a project or select No project." };
      }
      const chat = { ...previous, project: project?.path ?? project?.name ?? null };
      sidebar[index].chat = chat;
      return { ok: true, chat };
    },
    importCopies(rows, persist) {
      const additions = rows.map(({ chat, settled }) => ({ chat, settled }));
      function commit(next, failure) {
        const previous = sidebar;
        sidebar = next;
        try {
          if (persist()) return;
        } catch {
          // The renderer can lose its connection to the workspace during a save.
        }
        sidebar = previous;
        throw new Error(failure);
      }
      commit([...sidebar, ...additions], "Couldn’t save the imported copies. Check free space and permissions.");
      // Keep unrelated replies that arrived while the confirmation dialog was open.
      return () => {
        const added = new Set(additions);
        const remaining = sidebar.filter((row) => !added.has(row));
        if (sidebar.length - remaining.length !== additions.length || additions.some(({ chat }, i) =>
          chat !== rows[i].chat || drafts.has(draftKey(chat))))
          throw new Error("An imported chat changed. Your copies are still here.");
        commit(remaining, "Couldn’t undo the import. The copies are still here.");
      };
    },
    continueHere(copy, beforeAdd, project = null) {
      const destination = resolveChatDestination({
        machines,
        selection: { machineId: localMachineId, source: "local" },
        project,
      });
      if (!destination.ok) return destination;
      if (project !== null && (typeof project.path !== "string" || !project.path.trim()))
        return { ok: false, error: "Choose a local project or No project." };

      let validated;
      try {
        validated = JSON.parse(encodeHandoff(copy));
      } catch (error) {
        return { ok: false, error: error.message };
      }
      const chat = {
        id: newId(destination.machineId),
        machineId: destination.machineId,
        project: project?.path ?? null,
        title: validated.title,
        history: validated.messages,
      };
      try {
        beforeAdd?.(chat);
      } catch {
        return {
          ok: false,
          error: "Couldn’t save the new chat. Check free space and permissions, then try again.",
        };
      }
      sidebar.unshift(...createSidebar([chat]));
      return { ok: true, chat };
    },
    send({ ref = null, selection, project, text, model }) {
      if (typeof text !== "string" || !text.trim()) {
        return { ok: false, error: "Write a message before sending." };
      }

      const index = ref === null ? -1 : chatIndex(sidebar, ref);
      if (ref !== null && index === -1) {
        return { ok: false, error: "Cannot identify this chat. Select it again." };
      }
      const previous = sidebar[index]?.chat;
      if (previous) {
        selection = { machineId: previous.machineId, source: "user" };
        project = null;
      } else if (selection === undefined) {
        selection = { machineId: localMachineId, source: "local" };
      } else if (selection?.source !== "user") {
        return { ok: false, error: "Choose a machine for this chat." };
      }

      const destination = resolveChatDestination({ machines, selection, project });
      if (!destination.ok) {
        if (!previous) return destination;
        return {
          ok: false,
          error: "This chat’s machine is offline or unavailable. Reconnect it to reply.",
        };
      }

      const message = { role: "user", text };
      const chat = previous
        ? { ...previous, history: [...previous.history, message] }
        : {
            id: newId(destination.machineId),
            machineId: destination.machineId,
            project: project?.path ?? project?.name ?? null,
            title: text.trim().match(/^.{1,72}/u)[0],
            history: [message],
          };
      if (model != null) chat.model = model;

      if (previous) {
        // Like a new chat, it comes first.
        sidebar = reopenChat(sidebar, ref);
        sidebar = [{ ...sidebar[index], chat }, ...sidebar.toSpliced(index, 1)];
      } else {
        sidebar.unshift(...createSidebar([chat]));
      }
      drafts.delete(draftKey(ref));
      return { ok: true, chat };
    },
  };
}
