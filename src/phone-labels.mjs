const destinations = new Map([
  ["fedora-1", { label: "Fedora", icon: "desktop" }],
  ["petars-macbook-pro", { label: "MacBook", icon: "laptop" }],
  ["pi", { label: "Pi", icon: "pi" }],
]);
const limit = 12;
const key = (text) =>
  text.normalize("NFKC").replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, "").toLowerCase();

export function describeMachines(machines) {
  const hasMac = machines.some((m) => m.id === "petars-macbook-pro");
  const names = new Set(["all", ...destinations.keys()]);
  for (const host of destinations.values()) names.add(key(host.label));
  if (hasMac) names.add("mac");

  const conflicts = new Set();
  for (const { label } of machines) {
    const name = key(label);
    if (names.has(name)) conflicts.add(name);
    names.add(name);
  }

  const described = machines.map((machine) => {
    const { id } = machine;
    const fullLabel = machine.label.trim();
    const name = key(fullLabel);
    const host = destinations.get(id);
    const icon = host?.icon ?? (id === "mac" ? "laptop" : "desktop");
    let label = host?.label;
    // Keep the gateway's short ID visible when the same long name was supplied twice.
    if (id === "fedora-1" && fullLabel.length > limit && conflicts.has(name)) label = id;
    if (id === "mac" && !hasMac && name === "macbook") label = "MacBook";
    const compact = fullLabel.length <= limit && !/[\p{Bidi_Control}\p{Cc}]/u.test(fullLabel);
    if (!label && compact && name && !conflicts.has(name)) label = fullLabel;
    return { ...machine, label, fullLabel, icon };
  });

  // Assign fallbacks in ID order so a reordered refresh doesn't swap machine names.
  const unnamed = described.filter((m) => !m.label);
  let saved = 0;
  for (const m of unnamed.sort((a, b) => a.id.localeCompare(b.id))) {
    if (m.id.length <= limit && !names.has(key(m.id))) {
      m.label = m.id;
    } else {
      do {
        m.label = "Saved " + ++saved;
      } while (names.has(key(m.label)));
    }
    names.add(key(m.label));
  }
  return described;
}

export function machineSource({ label, id, fullLabel }) {
  return [...new Set([label, id, fullLabel].filter(Boolean))].join(" · ").replace(/[\p{Cc}\p{Bidi_Control}]/gu, "�");
}
