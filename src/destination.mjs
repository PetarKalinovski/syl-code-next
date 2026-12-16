function validId(id) {
  return typeof id === "string" && id.trim().length > 0;
}

function failure(error) {
  return { ok: false, error };
}

/**
 * Resolve one new chat against machines [{ id, kind: "computer" | "pi", online }].
 * Supply selection { machineId, source } using "user" for an explicit choice here
 * or "local" for the current computer's default. An optional project { machineId }
 * can constrain the choice. Returns { ok: true, machineId } or { ok: false, error }.
 */
export function resolveChatDestination({ machines, selection, project } = {}) {
  const machineId = selection?.machineId;
  if (!validId(machineId) || !["user", "local"].includes(selection.source)) {
    return failure("Choose a machine for this chat.");
  }

  if (project != null) {
    if (!validId(project.machineId)) {
      return failure("Project machine unavailable. Choose another project or start without one.");
    }
    if (project.machineId !== machineId) {
      return failure("This project is on another machine. Select that machine or change projects.");
    }
  }

  const matches = Array.isArray(machines)
    ? machines.filter((machine) => machine?.id === machineId)
    : [];
  if (matches.length !== 1 || !["computer", "pi"].includes(matches[0].kind)) {
    return failure("Cannot identify this machine. Refresh the machine list and choose again.");
  }

  const [machine] = matches;
  if (machine.kind === "pi" && selection.source !== "user") {
    return failure("Select the Pi explicitly or choose a computer.");
  }
  if (machine.online !== true) {
    return failure("The selected machine is offline. Reconnect it or choose another machine.");
  }
  return { ok: true, machineId };
}
