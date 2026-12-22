import { agentDefaults, briefLimit, taskAgent, validBrief, validTaskAgent } from "../src/agent-options.mjs";
import { optionalAgent, bindAgentFields } from "./agent-choice.mjs";
import { validAlias } from "../src/sidebar.mjs";
import { escape, icon } from "./icons.mjs";

const kickoff = "Start the mission.";

// Starts a mission when projects are given, otherwise edits the brief.
// pickFolder(project, done, refused) lets the person choose a folder. It hands the
// project to done, or why there is none to refused.
export function editMission({ projects, providers, brief = "", pickFolder, save }) {
  const creating = Boolean(projects);
  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.id = "mission-brief";
  dialog.setAttribute("aria-labelledby", "mission-title");
  dialog.innerHTML = `<form autocomplete="off" novalidate>
    <div class="heading"><h2 id="mission-title">${creating ? "New mission" : "Mission brief"}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close">${icon("close", 16)}</button>
    </div>
    ${creating ? `<label>Name<input name="name" maxlength="72" placeholder="What this mission is for"></label>
      <div class="model-settings"><div><label>Project<select name="project"></select></label>
        <button type="button" class="add-folder" aria-haspopup="dialog">${icon("folderPlus", 16)}<span></span></button></div>
        <label>Access<select name="mode"><option>Auto</option><option>Full access</option></select></label>
      </div>` : ""}
    <label>Brief<textarea name="brief" rows="${creating ? 5 : 9}"
      placeholder="The goal, the constraints and what done looks like."></textarea></label>
    ${creating ? optionalAgent("Coordinator") : ""}
    <p>${creating ? `Start mission sends “${kickoff}” with your brief. You can switch the coordinator or any task as you go.` :
      "The coordinator gets the new brief with your next message."}</p>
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
    project.replaceChildren(...projects.map(({ name, path }, index) => new Option(`${name} · ${path}`, index)));
    project.disabled = !projects.length;
    if (project.disabled) project.add(new Option("No projects yet"));
    else project.value = projects.indexOf(selected);
    dialog.querySelector(".add-folder span").textContent = project.disabled ? "Choose a folder" : "Add a folder";
  }
  if (creating) {
    listProjects(projects[0]);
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
    const title = name?.value.trim();
    if (creating && (!validAlias(title) || title.length > 72)) alert.textContent = "Give the mission a name.";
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
  (form.elements.name ?? form.elements.brief).focus();
}
