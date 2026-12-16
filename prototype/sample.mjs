export const machines = [
  { id: "mac", kind: "computer", name: "MacBook Pro", icon: "laptop", online: true },
  { id: "fedora", kind: "computer", name: "Fedora", icon: "desktop", online: true },
  { id: "pi", kind: "pi", name: "Raspberry Pi", icon: "pi", online: false },
];

export const folders = [
  { name: "Atlas", machineId: "fedora" },
  { name: "Garden", machineId: "fedora" },
  { name: "Sketchbook", machineId: "mac" },
  { name: "Weekends", machineId: "mac" },
  { name: "Kitchen", machineId: "pi" },
];

export const projects = [
  { name: "Daybreak", machineId: "fedora" },
  { name: "Fieldnotes", machineId: "mac" },
  { name: "Studio", machineId: "mac" },
];

function conversation(id, project, title, age, prompt, answer, machineId) {
  return {
    id,
    title,
    age,
    project: project?.name ?? null,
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
