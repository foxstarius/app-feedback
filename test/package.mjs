// Runs against dist, after a build: the server part has to load from both module formats.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const root = new URL("..", import.meta.url);
const run = (...args) => JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: "utf8" }));

// AWS Lambda, and so Vercel, runs Node with require() of ES modules turned off.
test("the server part loads with require() where ES modules can't be required", () => {
  const required = run("--no-experimental-require-module", "-e", 'console.log(JSON.stringify(Object.keys(require("app-feedback/server")).sort()))');
  const imported = run("--input-type=module", "-e", 'console.log(JSON.stringify(Object.keys(await import("app-feedback/server")).sort()))');
  assert.ok(required.includes("sendToGithub"));
  assert.deepEqual(required, imported);
});
