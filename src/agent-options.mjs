export const agentDefaults = Object.freeze({
  model: "",
  effort: "",
  account: "",
  remember: false,
});

export const effortLevels = ["low", "medium", "high", "xhigh"];

export function validOptions(value) {
  return value !== null && typeof value === "object" &&
    Object.keys(value).every((key) => Object.hasOwn(agentDefaults, key)) &&
    typeof value.model === "string" && /^(?:[\w][\w./:+-]{0,127})?$/.test(value.model) &&
    (value.effort === "" || effortLevels.includes(value.effort)) &&
    typeof value.account === "string" && /^[\w .-]{0,64}$/.test(value.account) &&
    typeof value.remember === "boolean";
}

export function validSessionId(id) {
  return typeof id === "string" &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);
}

export function validSession(value) {
  return value !== null && typeof value === "object" && Object.keys(value).length === 2 &&
    validSessionId(value.id) &&
    typeof value.scope === "string" && /^[a-f\d]{64}$/.test(value.scope);
}
