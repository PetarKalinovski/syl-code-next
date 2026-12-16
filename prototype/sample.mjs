import { folderLabel } from "../src/projects.mjs";

export const machines = [
  {
    id: "mac",
    home: "/Users/petar",
    kind: "computer",
    name: "MacBook Pro",
    icon: "laptop",
    online: true,
  },
  { id: "fedora", home: "/home/petar", kind: "computer", name: "Fedora", icon: "desktop", online: true },
  { id: "pi", home: "/home/pi", kind: "pi", name: "Raspberry Pi", icon: "pi", online: false },
];

const workspaces = {
  fedora: [
    "Atlas",
    "Atlas/web",
    "Atlas/web/src",
    "Atlas/server",
    "Garden",
    "Garden/notes",
    "Daybreak",
    "Daybreak/src",
  ],
  mac: [
    "Sketchbook",
    "Sketchbook/Drawings",
    "Weekends",
    "Weekends/Maps",
    "Studio",
    "Studio/web",
    "Fieldnotes",
  ],
  pi: ["Kitchen", "Kitchen/radio", "Kitchen/lights", "Sensors"],
};

export const folders = machines.flatMap(({ id: machineId, home }) => {
  const paths = new Set([
    "/opt",
    "/opt/tools",
    "/var",
    "/var/log",
    home.slice(0, home.lastIndexOf("/")),
    home,
  ]);
  for (const part of ["Desktop", "Documents", "Documents/Projects", "Downloads", "Pictures", "src"])
    paths.add(home + "/" + part);
  for (const part of workspaces[machineId]) paths.add(home + "/src/" + part);
  return Array.from(paths, (path) => ({ machineId, path, name: folderLabel(path) }));
});

export const projects = ["Daybreak", "Fieldnotes", "Studio"].map((name) =>
  folders.find((folder) => folder.name === name),
);

export const sampleRepositories = [
  "northstar/daybreak",
  "northstar/atlas-web",
  "fieldwork/fieldnotes",
  "small-hours/studio",
  "northstar/atlas-api",
  "weekend-labs/wayfinder",
  "fieldwork/orchard",
  "small-hours/dusk",
  "weekend-labs/radio",
  "fieldwork/wayfinder",
  "northstar/lantern",
  "small-hours/ink",
];

function conversation(id, project, title, age, prompt, answer, machineId) {
  return {
    id,
    title,
    age,
    project: project?.path ?? null,
    machineId: machineId ?? project.machineId,
    history: [
      { role: "user", text: prompt },
      { role: "assistant", text: answer },
    ],
  };
}

const [daybreak, fieldnotes, studio] = projects;
export const chats = [
  conversation(
    "greeting",
    daybreak,
    "Adaptive welcome screen",
    "2m",
    "Can the welcome screen change with the time of day? I’d love a softer look in the evening.",
    "I made three versions that follow the device’s local time. Try switching between them to see how the light changes.",
  ),
  conversation(
    "theme",
    daybreak,
    "Color tokens",
    "24m",
    "Which colors are shared by the themes?",
    "The neutral scale and border colors stay the same. Each theme supplies its own sky, foreground and accent colors.",
  ),
  conversation(
    "focus",
    daybreak,
    "Keyboard navigation",
    "1h",
    "How should focus move when the preview closes?",
    "Return focus to the button that opened it. Escape should dismiss the preview and leave the conversation open.",
  ),
  conversation(
    "sync",
    fieldnotes,
    "Offline sync",
    "3h",
    "What happens if I edit the same note on two devices?",
    "If both devices changed the same paragraph, keep both copies and show the differences. Changes to different paragraphs can usually be combined.",
  ),
  conversation(
    "search",
    fieldnotes,
    "Search by location",
    "5h",
    "Could I find my hiking notes from Ohrid?",
    "Yes. Search the place name and include location tags alongside titles and note text.",
  ),
  conversation(
    "theme",
    studio,
    "Portfolio typography",
    "1d",
    "What would pair well with the serif titles?",
    "A restrained sans serif for captions would keep the focus on the work. Try slightly more spacing in the small labels.",
  ),
  conversation(
    "reading",
    null,
    "Weekend reading list",
    "1d",
    "Give me two ideas for a design reading list.",
    "Start with The Design of Everyday Things for interactions and Thinking with Type for typography.",
    "mac",
  ),
  conversation(
    "radio",
    null,
    "Kitchen radio",
    "2d",
    "Could we give the radio a sleep timer?",
    "A single press could add fifteen minutes. Hold the button to clear the timer.",
    "pi",
  ),
];

export const settled = [
  conversation(
    "spacing",
    daybreak,
    "Spacing scale",
    "3d",
    "How small can we go?",
    "Use a four-point step for small gaps.",
  ),
  conversation(
    "import",
    fieldnotes,
    "Markdown import",
    "4d",
    "What happens to the original file?",
    "It stays intact. Import makes a local copy.",
  ),
  conversation(
    "intro",
    studio,
    "Homepage copy",
    "6d",
    "Can you shorten the intro?",
    "Design and development from Skopje.",
  ),
];
