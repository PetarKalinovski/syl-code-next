import {relative} from "node:path";

// Read the test runner's events. User output is a separate event stream.
export default async function* counts(events) {
  const result = {tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0};
  for await (const {type, data} of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.skip !== undefined && data.skip !== false) result.skipped++;
    if (data.todo !== undefined && data.todo !== false) result.todo++;
    if (type === "test:fail") {
      result.fail++;
      console.error(data.name, data.details?.error);
    }
    if (data.details?.type === "suite") continue;
    // Node emits a synthetic file-level success when no tests register.
    // A registered test can have the same name. Its event carries the entry file.
    if (!data.entryFile && data.file &&
        (data.name === data.file || data.name === relative(process.cwd(), data.file))) continue;
    result.tests++;
    if (type === "test:pass" && !data.skip && !data.todo) result.pass++;
  }
  yield JSON.stringify(result);
}
