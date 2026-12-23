import { agentDefaults, briefLimit, taskAgent, validBrief, validTaskAgent } from "../src/agent-options.mjs";
import { optionalAgent, bindAgentFields } from "./agent-choice.mjs";
import { folderLabel, parentPath } from "../src/projects.mjs";
import { validAlias } from "../src/sidebar.mjs";
import { icon } from "./icons.mjs";

const kickoff = "Start the mission.";

// The first words of the brief, without a list or heading mark.
function nameFrom(brief) {
  const lines = brief.split("\n").map((line) => line.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ").trim()
    .replace(/^((#+|[>*+-]+|\d+[.)])(\s+|$))+/, "").slice(0, 72).replace(/[\ud800-\udbff]$/, "").trim());
  return lines.find((line) => /[^\s#>*+_=-]/.test(line)) ?? "New mission";
}

// Starts a mission when projects are given, in the selected one, otherwise edits the brief.
// pickFolder(project, done, refused) lets the person choose a folder. It hands the
// project to done, or why there is none to refused.
export function editMission({ projects, selected, providers, brief = "", pickFolder, save }) {
  const creating = Boolean(projects);
  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.id = "mission-brief";
  dialog.setAttribute("aria-labelledby", "mission-title");
  dialog.innerHTML = `<form autocomplete="off" novalidate>
    <div class="heading"><h2 id="mission-title">${creating ? "New mission" : "Mission brief"}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close">${icon("close", 16)}</button>
    </div>
    <label>Brief<textarea name="brief" rows="${creating ? 5 : 9}"
      placeholder="The goal, the constraints and what done looks like."></textarea></label>
    ${creating ? `<label>Name<input name="name" maxlength="72" placeholder="Taken from the brief"></label>
      <div class="model-settings"><div><label>Project<select name="project"></select></label>
        <button type="button" class="add-folder" aria-haspopup="dialog">${icon("folderPlus", 16)}<span></span></button></div>
        <label>Access<select name="mode"><option>Auto</option><option>Full access</option></select></label>
      </div>` : ""}
    ${creating ? optionalAgent("Coordinator") : ""}
    ${creating ? "" : "<p>The coordinator gets the new brief with your next message.</p>"}
    <p role="alert"></p>
    <footer><button type="button" data-dismiss>Cancel</button>
      <button class="apply">${creating ? "Start mission" : "Save brief"}</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  // Markup would drop a leading newline.
  form.elements.brief.value = brief;
  const alert = dialog.querySelector("[role=alert]");
  let choice, signIn, refusal = "";
  // Start waits for a folder and a sign-in, and what is missing stays named.
  function refresh() {
    const { project } = form.elements;
    if (creating) dialog.querySelector(".apply").disabled = project.disabled || !choice?.profile;
    alert.textContent = refusal || signIn || (project?.disabled ? "Choose a folder on this computer first." : "");
  }
  function listProjects(selected) {
    const { project } = form.elements;
    // Folders with the same name also show where they are.
    project.replaceChildren(...projects.map(({ name, path }, index) => new Option(
      projects.some((other) => other.path !== path && other.name === name) ? `${name} · ${folderLabel(parentPath(path)) ?? "/"}` : name, index)));
    project.disabled = !projects.length;
    if (project.disabled) project.add(new Option("No projects yet"));
    else project.value = projects.indexOf(selected);
    dialog.querySelector(".add-folder span").textContent = project.disabled ? "Choose a folder" : "Add a folder";
  }
  if (creating) {
    listProjects(projects.includes(selected) ? selected : projects[0]);
    const refuse = (reason) => {
      refusal = reason;
      refresh();
      if (reason) alert.scrollIntoView({ block: "nearest" });
    };
    dialog.querySelector(".add-folder").onclick = () => {
      refuse("");
      pickFolder(projects[form.elements.project.value], (project) => {
        if (!projects.includes(project)) projects.unshift(project);
        listProjects(project);
        refresh();
        form.elements.project.focus();
      }, refuse);
    };
  }
  form.oninput = () => {
    refusal = "";
    refresh();
  };
  for (const button of dialog.querySelectorAll("[data-dismiss]")) button.onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    const { name, project, mode } = form.elements;
    const text = form.elements.brief.value;
    const title = name && (name.value.trim() || nameFrom(text));
    if (creating && title && (!validAlias(title) || title.length > 72)) alert.textContent = "Use a name on one line.";
    else if (creating && !validTaskAgent(choice)) alert.textContent = "Check the sign-in and model ID, or leave the model blank.";
    else if (!validBrief(text)) alert.textContent = `Write a brief up to ${briefLimit / 1024} KiB.`;
    else {
      const error = save(creating ? {
        title, project: projects[Number(project.value)], choice, mode: mode.value, brief: text, kickoff,
      } : { brief: text });
      if (error) alert.textContent = error;
      else dialog.close("saved");
    }
  };
  dialog.onclose = () => {
    dialog.remove();
    // Adding a folder redraws the sidebar and the button that opened this.
    if (creating && dialog.returnValue !== "saved" && !trigger.isConnected)
      document.querySelector('[data-action="new-mission"]')?.focus();
  };
  dialog.showModal();
  if (creating) bindAgentFields(dialog, taskAgent(providers[0], agentDefaults), (selected, state) => {
    choice = selected;
    signIn = state?.error;
    refresh();
  });
  form.elements.brief.focus();
}
