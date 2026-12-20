import { briefLimit, validBrief } from "../src/agent-options.mjs";
import { validAlias } from "../src/sidebar.mjs";
import { escape, icon } from "./icons.mjs";

const kickoff = "Start the mission.";

// Starts a mission when projects are given, otherwise edits the brief.
export function editMission({ projects, providers, brief = "", save }) {
  const creating = Boolean(projects);
  const dialog = document.createElement("dialog");
  dialog.id = "mission-brief";
  dialog.setAttribute("aria-labelledby", "mission-title");
  dialog.innerHTML = `<form autocomplete="off" novalidate>
    <div class="heading"><h2 id="mission-title">${creating ? "New mission" : "Mission brief"}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close">${icon("close", 16)}</button>
    </div>
    ${creating ? `<label>Name<input name="name" maxlength="72" placeholder="What this mission is for"></label>
      <label>Project<select name="project">${projects.map((project, index) =>
        `<option value="${index}">${escape(project.name)} · ${escape(project.path)}</option>`).join("")}</select></label>
      <div class="model-settings">
        <label>Agent<select name="provider">${providers.map((provider) =>
          `<option>${escape(provider)}</option>`).join("")}</select></label>
        <label>Access<select name="mode"><option>Auto</option><option>Full access</option></select></label>
      </div>` : ""}
    <label>Brief<textarea name="brief" rows="9"
      placeholder="The goal, the constraints and what done looks like."></textarea></label>
    <p>${creating ? `The coordinator gets this brief with every message. It plans the work, runs tasks on their own
      branches and merges what's ready. Start mission sends “${kickoff}”` :
      "The coordinator gets the new brief with your next message."}</p>
    <p role="alert"></p>
    <footer><button type="button" data-dismiss>Cancel</button>
      <button class="apply" ${creating && !projects.length ? "disabled" : ""}>${creating ? "Start mission" : "Save brief"}</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  // Markup would drop a leading newline.
  form.elements.brief.value = brief;
  const alert = dialog.querySelector("[role=alert]");
  const blocked = creating && !projects.length;
  if (blocked) alert.textContent = "Add a project on this computer first.";
  form.oninput = () => { if (!blocked) alert.textContent = ""; };
  for (const button of dialog.querySelectorAll("[data-dismiss]")) button.onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    const { name, project, provider, mode } = form.elements;
    const text = form.elements.brief.value;
    const title = name?.value.trim();
    if (creating && (!validAlias(title) || title.length > 72)) alert.textContent = "Give the mission a name.";
    else if (!validBrief(text)) alert.textContent = `Write a brief up to ${briefLimit / 1024} KiB.`;
    else {
      const error = save(creating ? {
        title, project: projects[Number(project.value)], provider: provider.value, mode: mode.value, brief: text, kickoff,
      } : { brief: text });
      if (error) alert.textContent = error;
      else dialog.close();
    }
  };
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  (form.elements.name ?? form.elements.brief).focus();
}
