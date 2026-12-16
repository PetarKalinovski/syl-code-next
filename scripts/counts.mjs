import {relative} from "node:path";

// Node also emits events for the file wrapper. A real test with the same name
// has an entry file on runtimes that expose that field.
function fileEvent(data) {
  return !data.entryFile && data.file &&
    (data.name === data.file || data.name === relative(process.cwd(), data.file));
}

// Read the test runner's events. User output is a separate event stream.
export default async function* counts(events) {
  const result = {tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0};
  let registered = 0;
  let finished = 0;
  let awaitingFileSummary = false;
  for await (const {type, data} of events) {
    if (type === "test:enqueue" && !fileEvent(data)) {
      registered++;
      if (data.entryFile) awaitingFileSummary = true;
    }
    if (type === "test:summary" && data.file) awaitingFileSummary = false;
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.skip !== undefined && data.skip !== false) result.skipped++;
    if (data.todo !== undefined && data.todo !== false) result.todo++;
    if (type === "test:fail") {
      result.fail++;
      console.error(data.name, data.details?.error);
    }
    if (fileEvent(data)) continue;
    finished++;
    if (data.details?.type === "suite") continue;
    result.tests++;
    if (type === "test:pass" && !data.skip && !data.todo) result.pass++;
  }
  // A test can exit its worker with status zero before Node finishes the file.
  result.incomplete = registered > finished || awaitingFileSummary;
  yield JSON.stringify(result);
}
