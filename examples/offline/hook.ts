// A minimal pre_tool policy. Deny a named path to demonstrate interception.
const call = JSON.parse(await Bun.stdin.text()) as {
  arguments: { path?: string };
};
if (call.arguments.path === 'blocked.txt') {
  console.log(JSON.stringify({ reason: 'Example policy blocks this path' }));
  process.exitCode = 2;
}

export {};
