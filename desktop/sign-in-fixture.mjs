// Goes first in a stand-in for a CLI. Before Syl reuses a session it asks who
// is signed in, and the real CLIs answer that without a prompt.
export const signInAnswer = `
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "me@example.invalid", orgId: "org" }));
  process.exit(0);
}
if (process.argv[2] === "app-server") {
  const answers = { initialize: {}, "account/read": { account: { type: "chatgpt", email: "me@example.invalid" }, userId: "one" } };
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (id !== undefined) console.log(JSON.stringify(answers[method] ? { id, result: answers[method] } : { id, error: { code: -1 } }));
  });
  return;
}
`;
