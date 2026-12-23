import { escape, icon } from "./icons.mjs";

// Asks once before something can't be undone. Resolves to false, or to { checked }.
export function confirmAction({ title, text = [], action, check }) {
  const dialog = document.createElement("dialog");
  dialog.id = "confirm";
  dialog.setAttribute("aria-labelledby", "confirm-title");
  dialog.innerHTML = `<h2 id="confirm-title">${escape(title)}</h2>
    ${text.filter(Boolean).map((line) => `<p>${escape(line)}</p>`).join("")}
    ${check ? `<label class="check"><input type="checkbox">${escape(check)}</label>` : ""}
    <footer><button data-cancel>Cancel</button><button data-confirm autofocus>${escape(action)}</button></footer>`;
  const { promise, resolve } = Promise.withResolvers();
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  dialog.querySelector("[data-confirm]").onclick = () => dialog.close("confirm");
  dialog.onclose = () => {
    dialog.remove();
    resolve(dialog.returnValue === "confirm" && { checked: Boolean(dialog.querySelector("input")?.checked) });
  };
  document.body.append(dialog);
  dialog.showModal();
  return promise;
}

// Beside what was clicked, and always inside the window.
export function placeMenu(dialog, anchor) {
  if (!anchor || !matchMedia("(min-width: 681px)").matches) return;
  const { left, bottom } = anchor.getBoundingClientRect?.() ?? anchor;
  const { width, height } = dialog.getBoundingClientRect();
  dialog.style.margin = "0";
  dialog.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + "px";
  dialog.style.top = Math.max(8, Math.min(bottom + 4, innerHeight - height - 8)) + "px";
}

// items: { label, symbol, run, danger, disabled, note }. Empty ones are left out.
export function openMenu({ label, anchor, items, closed }) {
  const dialog = document.createElement("dialog");
  dialog.className = "menu";
  dialog.setAttribute("aria-label", label);
  const shown = items.filter(Boolean);
  dialog.innerHTML = shown.map((item, index) => `<button class="option${item.danger ? " danger" : ""}" data-index="${index}" ${item.action ? `data-action="${item.action}"` : ""} ${item.disabled ? "disabled" : ""}>
    ${icon(item.symbol, 16)}<span>${escape(item.label)}${item.note ? `<small>${escape(item.note)}</small>` : ""}</span></button>`).join("");
  let chosen;
  dialog.onclick = (event) => {
    const option = event.target.closest(".option");
    if (option) chosen = shown[option.dataset.index];
    if (option || event.target === dialog) dialog.close();
  };
  dialog.onkeydown = (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const options = [...dialog.querySelectorAll(".option:enabled")];
    options.at((options.indexOf(document.activeElement) + step) % options.length)?.focus();
  };
  dialog.onclose = () => {
    dialog.remove();
    if (chosen) chosen.run();
    else closed?.();
  };
  document.body.append(dialog);
  dialog.showModal();
  placeMenu(dialog, anchor);
}
