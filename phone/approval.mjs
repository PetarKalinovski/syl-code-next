import { escape, icon } from "../prototype/icons.mjs";

export async function reviewCommand(link, destination, signal, trackDialog, report) {
  const dialog = document.querySelector("#approval");
  if (signal.aborted || dialog.open || dialog.onclose) return;
  const controller = new AbortController();
  const reading = AbortSignal.any([signal, controller.signal]);
  const { host, machine } = link;
  const label = escape(machine.label);
  dialog.innerHTML = `<div class="info-header"><strong>${icon("shield")} ${label}</strong>
    <button aria-label="Cancel review">${icon("close", 19)}</button></div>
    <h2 id="approval-title">Review command</h2>
    <p dir="auto">${escape(destination.title)}</p>
    <div id="question"></div><p role="status">Checking the request on ${label}…</p>`;
  // The browser queues the close event. Revoke a pending decision before dismissing.
  const close = () => {
    controller.abort();
    dialog.close();
  };
  dialog.querySelector("button").onclick = close;
  dialog.oncancel = close;
  const status = dialog.querySelector('[role="status"]');
  const question = dialog.querySelector("#question");
  const closed = new Promise((resolve) => {
    dialog.onclose = () => {
      dialog.onclose = dialog.oncancel = null;
      controller.abort();
      resolve();
    };
  });
  dialog.showModal();
  trackDialog("approval", closed, close);
  signal.addEventListener("abort", close, { once: true });
  closed.then(() => signal.removeEventListener("abort", close));
  try {
    const review = await host.reviewCommand(destination, reading);
    if (!dialog.open || reading.aborted) return;
    status.textContent = "";
    question.innerHTML = `<small>${escape(destination.instanceId)} · Chat folder · <bdi dir="ltr">${escape(review.folder)}</bdi></small>
      <pre dir="ltr">${escape(review.prompt)}</pre>
      ${review.reason ? "<p>" + escape(review.reason) + "</p>" : ""}`;
    for (const { decision, label: description, warning } of review.choices) {
      const button = document.createElement("button");
      const allow = decision === "accept";
      if (allow) button.className = "primary";
      button.textContent = (allow ? "Allow once on " : "Decline on ") + machine.label;
      if (description !== (allow ? "Allow once" : "Decline") || warning)
        question.insertAdjacentHTML("beforeend",
          "<small>" + escape([description, warning].filter(Boolean).join(" · ")) + "</small>");
      button.onclick = async () => {
        if (reading.aborted || !dialog.open) return;
        for (const action of question.querySelectorAll("button")) action.disabled = true;
        status.textContent = "Checking the request again…";
        try {
          await host.respond(destination, review, decision, reading);
          if (reading.aborted) return;
          report("Response confirmed by " + machine.label + ".");
          close();
        } catch {
          if (!reading.aborted) status.textContent =
            "Response unconfirmed. The request may have changed. Check the chat on " + machine.label + ".";
        }
      };
      question.append(button);
    }
  } catch {
    if (!reading.aborted) status.textContent =
      "This request changed or needs review on " + machine.label + ".";
  }
}
