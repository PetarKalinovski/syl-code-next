import { destinationPicker, reviewCopy } from "./handoff.mjs";
import { icon } from "./icons.mjs";

export function transferDialog({ current, projects, local, continueHere }) {
  const api = window.sylTransfers;
  const dialog = document.createElement("dialog");
  dialog.id = "transfer";
  dialog.setAttribute("aria-labelledby", "transfer-title");
  dialog.innerHTML = `
    <div class="heading"><h2 id="transfer-title">Transfer a copy</h2>
      <button class="square" data-close aria-label="Close transfer">${icon("close", 17)}</button></div>
    <p>Send selected text between your computers on Tailscale. The original chat, files and drafts stay in place.</p>
    <section data-send>
      <h3>Send this chat</h3>
      <p data-help></p>
      <div><input type="password" autocomplete="off" aria-label="Receiving link" placeholder="Paste receiving link">
        <button data-check disabled>Review</button></div>
    </section>
    <section data-inbox>
      <h3></h3>
      <p data-explain>The link accepts one copy for 10 minutes. It shares the folder name. Only give it to a device you trust.</p>
      <label class="copy-project">Destination project</label>
      <button data-receive>Copy receiving link</button>
      <button data-accept hidden>Review incoming text</button>
      <button data-stop hidden>Stop receiving</button>
    </section>
    <p role="status"></p>`;
  const get = (selector) => dialog.querySelector(selector);
  const status = get("[role=status]");
  const input = get("input");
  const receive = get("[data-receive]");
  const stop = get("[data-stop]");
  const accept = get("[data-accept]");
  const check = get("[data-check]");
  const destination = destinationPicker(get("label"), projects);
  get("[data-inbox] h3").textContent = "Receive on " + local.replace(/^This /, "this ");
  const empty = !current.history.length;
  get("[data-help]").textContent = empty ? "Open a chat with messages to send a copy." :
    "On the other computer, choose Transfer a copy and copy its receiving link.";
  input.parentElement.hidden = empty;
  let receiving;
  function clear() {
    if (receiving) void api.stop(receiving.id);
    receiving = null;
    get("[data-send]").hidden = get("select").disabled = receive.hidden = false;
    stop.hidden = accept.hidden = true;
    stop.textContent = "Stop receiving";
    status.textContent = "";
  }
  const unsubscribe = api.onChange(({ id, ended, sender, copy }) => {
    if (receiving?.id !== id || receiving.copy) return;
    if (ended) {
      clear();
      status.textContent = "Receiving ended. Copy a new link to try again.";
      return;
    }
    receiving.sender = sender;
    receiving.copy = copy;
    accept.hidden = false;
    stop.textContent = "Discard copy";
    status.textContent = "Copy received. Check the contents before creating a chat.";
  });
  receive.onclick = async () => {
    if (receiving) return;
    const session = { id: crypto.randomUUID(), project: destination() };
    receiving = session;
    get("[data-send]").hidden = get("select").disabled = receive.hidden = true;
    stop.hidden = false;
    status.textContent = "Preparing a private link…";
    const result = await api.receive(session.id, session.project).catch(() => ({ error: "Couldn’t receive a copy." }));
    if (receiving !== session || session.copy) return;
    if (result.error) {
      clear();
      status.textContent = result.error;
    } else status.textContent = "Link copied for " + result.host + ". Keep this open while sending from the other computer.";
  };
  stop.onclick = clear;
  accept.onclick = async () => {
    const { copy, project, sender } = receiving;
    if (await reviewCopy({
      title: copy.title, history: copy.messages, from: sender, to: local,
      note: "The sender supplied this computer name. Create a separate chat under " + (project?.path ?? "No project") +
        ". No files or permissions transfer. Nothing runs until you send.",
      commit: (copy) => continueHere(copy, project),
    })) dialog.close();
  };
  input.oninput = () => { check.disabled = !input.value.trim(); status.textContent = ""; };
  check.onclick = async () => {
    const link = input.value.trim();
    check.disabled = input.disabled = receive.disabled = true;
    status.textContent = "Checking the destination…";
    try {
      const result = await api.check(link);
      if (!dialog.open) return;
      if (result.error) {
        status.textContent = result.error;
        return;
      }
      status.textContent = "";
      const sent = await reviewCopy({
        title: current.title, history: current.history, from: result.sender, to: result.host, save: "Send copy",
        note: (result.project === null ? "No project" : "Folder · " + result.project) +
          ". Sends your computer name, the title and selected text. No files. Review again on the other computer.",
        commit: async (copy) => {
          const result = await api.send(link, copy);
          if (!result.received) throw new Error(result.error || "Check the receiving computer before retrying.");
          return true;
        },
      });
      if (sent) {
        input.value = "";
        status.textContent = "Copy delivered. Review it on " + result.host + " to create the chat.";
      }
    } catch {
      status.textContent = "Check the receiving computer before trying again.";
    } finally {
      input.disabled = receive.disabled = false;
      check.disabled = !input.value.trim();
    }
  };
  get("[data-close]").onclick = () => dialog.close();
  dialog.onclose = () => { unsubscribe(); clear(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
}
