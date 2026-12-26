import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildIssue, cleanReport, IDEA_TITLE_PREFIX, ISSUE_TITLE_PREFIX, OTHER_TITLE_PREFIX, SCREENSHOT_BRANCH, sendToGithub,
  type ReportMeta, type StoredReport,
} from "../src/server.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const JPG = "data:image/jpeg;base64,/9j/4AAQ";

const report = (overrides: Partial<StoredReport> = {}): StoredReport => ({
  title: "The list is empty",
  description: "I opened the list and nothing showed.",
  url: "https://app.example.com/items/1?tab=list",
  userAgent: "Mozilla/5.0",
  viewport: { width: 1440, height: 900 },
  colorMode: "light",
  errors: [{ message: "TypeError: x is undefined", stack: "at List (List.tsx:10)", source: "window.onerror", at: "10:00:01" }],
  console: [{ level: "warn", message: "slow render", at: "10:00:00" }],
  requests: [{ method: "GET", url: "/api/items?id=1", status: 500, message: "boom", durationMs: 120, at: "10:00:02" }],
  ...overrides,
});
const meta: ReportMeta = { id: "r1", createdAt: new Date("2026-01-02T10:00:00Z"), reporter: { name: "sam", role: "user" } };

const cleaned = (body: unknown) => {
  const result = cleanReport(body);
  assert.ok(result.ok);
  return result.report;
};
const refusal = (body: unknown, options?: { maxScreenshotChars?: number }) => {
  const result = cleanReport(body, options);
  return result.ok ? undefined : result.code;
};

describe("cleanReport", () => {
  it("requires a title, whatever is sent", () => {
    for (const body of [{ title: "  " }, {}, null, undefined, "text", 3, []]) assert.equal(refusal(body), "title-required");
  });

  it("keeps only the newest diagnostics and drops malformed entries", () => {
    const result = cleaned({
      title: "x",
      console: Array.from({ length: 80 }, (_, i) => ({ level: "error", message: `line ${i}` })),
      requests: [{ method: "post", url: "/api/x", status: 502 }, { url: 3, status: 500 }, "junk"],
      errors: [{ message: "" }, { message: "real", stack: "s".repeat(10_000) }],
      viewport: { width: "wide" },
    });
    assert.equal(result.console.length, 50);
    assert.equal(result.console[0].message, "line 30");
    assert.deepEqual(result.requests, [{ method: "POST", url: "/api/x", status: 502, message: undefined, durationMs: undefined, at: undefined }]);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].stack?.length, 6_000);
    assert.equal(result.viewport, undefined);
  });

  it("clamps the texts and leaves out unknown fields", () => {
    const result = cleaned({ title: "t".repeat(500), description: "d".repeat(20_000), admin: true });
    assert.equal(result.title.length, 200);
    assert.equal(result.description.length, 10_000);
    assert.ok(!("admin" in result));
  });

  it("keeps a known kind and treats anything else as a problem", () => {
    assert.equal(cleaned({ title: "x", kind: "idea" }).kind, "idea");
    assert.equal(cleaned({ title: "x", kind: "other" }).kind, "other");
    assert.equal(cleaned({ title: "x", kind: "something" }).kind, "problem");
    assert.equal(cleaned({ title: "x" }).kind, "problem");
  });

  it("accepts up to three PNG or JPEG data URLs", () => {
    assert.deepEqual(cleaned({ title: "x", screenshots: [PNG, JPG] }).screenshots, [PNG, JPG]);
    assert.equal(refusal({ title: "x", screenshots: [PNG, PNG, PNG, PNG] }), "too-many-screenshots");
    assert.equal(refusal({ title: "x", screenshots: ["https://example.com/x.png"] }), "screenshot-type");
    assert.equal(refusal({ title: "x", screenshots: ["data:image/svg+xml;base64,PHN2Zz4="] }), "screenshot-type");
    assert.equal(refusal({ title: "x", screenshots: [PNG] }, { maxScreenshotChars: 10 }), "screenshot-too-large");
  });
});

describe("buildIssue", () => {
  it("names the instance in the title and puts diagnostics in collapsed sections", () => {
    const { title, body } = buildIssue(report(), meta, { urls: ["https://github.com/o/r/blob/x.png?raw=true"], errors: [] });
    assert.equal(title, `${ISSUE_TITLE_PREFIX} The list is empty (app.example.com)`);
    for (const part of [
      "## What happened\n\nI opened the list and nothing showed.",
      "**Reported by:** sam (user)",
      "**When:** 2026-01-02T10:00:00.000Z",
      "**Window:** 1440×900, light mode",
      "**Report id:** `r1`",
      "## Screenshot\n\n![screenshot 1](https://github.com/o/r/blob/x.png?raw=true)",
      "<details><summary>Errors (1)</summary>",
      "GET /api/items?id=1 → 500 (120 ms)",
      "<details><summary>Console (1)</summary>",
    ]) assert.ok(body.includes(part), part);
    assert.ok(!body.includes("**App:**"));
  });

  it("names the app when it is given", () => {
    assert.ok(buildIssue(report(), { ...meta, app: "stock" }).body.includes("**App:** stock"));
  });

  it("titles an idea as a feature request", () => {
    const { title, body } = buildIssue(report({ kind: "idea", description: "Export a list" }), meta);
    assert.equal(title, `${IDEA_TITLE_PREFIX} The list is empty (app.example.com)`);
    assert.ok(body.includes("## What it would help with\n\nExport a list"));
  });

  it("doesn't call it a bug when the app hasn't asked", () => {
    const { title, body } = buildIssue(report({ kind: "other" }), meta);
    assert.equal(title, `${OTHER_TITLE_PREFIX} The list is empty (app.example.com)`);
    assert.ok(body.includes("## What they wrote\n\nI opened the list"));
  });

  it("keeps a code fence intact when the content contains backticks", () => {
    const { body } = buildIssue(report({ errors: [{ message: "bad ``` fence" }] }), meta);
    assert.ok(body.includes("````\n[] bad ``` fence\n````"));
  });

  it("caps the body below GitHub's limit", () => {
    const { body } = buildIssue(report({ description: "x".repeat(70_000) }), meta);
    assert.ok(body.length < 65_536);
    assert.ok(body.includes("the full report is kept in the app"));
  });
});

type Call = { method: string; path: string; body: any; headers: Record<string, string> };
const API = "https://api.github.com/repos/owner/repo";

const fakeGithub = (answer: (call: Call) => { status: number; body: any }) => {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call = {
      method: init.method!, path: url.replace(API, ""), body: init.body ? JSON.parse(init.body as string) : undefined,
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    const { status, body } = answer(call);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, options: { repo: "owner/repo", token: "test-token", fetch: fetchImpl } };
};
const created = { status: 201, body: { number: 7, html_url: "https://github.com/owner/repo/issues/7", sha: "s" } };

describe("sendToGithub", () => {
  it("does nothing without a repository and token", async () => {
    assert.equal((await sendToGithub(report(), meta, null)).status, "not-configured");
    assert.equal((await sendToGithub(report(), meta, { repo: "owner/repo", token: "" })).status, "not-configured");
  });

  it("never sends the token to an address made from a malformed repository", async () => {
    const { calls, options } = fakeGithub(() => created);
    assert.equal((await sendToGithub(report(), meta, { ...options, repo: "owner/repo/../../x" })).status, "failed");
    assert.equal(calls.length, 0);
  });

  it("uploads the screenshot to its branch and links it from the issue", async () => {
    const { calls, options } = fakeGithub(() => created);
    const result = await sendToGithub(report({ screenshots: [PNG] }), meta, options);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ["PUT /contents/screenshots/r1.png", "POST /issues"]);
    assert.equal(calls[0].body.content, "iVBORw0KGgo=");
    assert.equal(calls[0].body.branch, SCREENSHOT_BRANCH);
    assert.equal(result.status, "sent");
    assert.equal(result.issueNumber, 7);
    assert.equal(result.issueUrl, "https://github.com/owner/repo/issues/7");
    assert.ok(calls[1].body.body.includes(`blob/${SCREENSHOT_BRANCH}/screenshots/r1.png?raw=true`));
    assert.ok(!("labels" in calls[1].body));
  });

  it("creates the screenshot branch as an orphan when it does not exist", async () => {
    const { calls, options } = fakeGithub(({ method, path }) =>
      method === "PUT" ? { status: 404, body: { message: "Branch not found" } } : { status: 201, body: { ...created.body, sha: `sha-${path.split("/").pop()}` } }
    );
    await sendToGithub(report({ screenshots: [PNG] }), meta, { ...options, branchFiles: { "host.json": "{}" } });
    assert.deepEqual(calls.map((c) => c.path), ["/contents/screenshots/r1.png", "/git/blobs", "/git/trees", "/git/commits", "/git/refs", "/issues"]);
    assert.deepEqual(calls[2].body.tree.map((f: any) => f.path), ["screenshots/r1.png", "host.json"]);
    assert.deepEqual(calls[3].body.parents, []);
    assert.deepEqual(calls[4].body, { ref: `refs/heads/${SCREENSHOT_BRANCH}`, sha: "sha-commits" });
  });

  it("still creates the issue when the screenshot upload fails", async () => {
    const { calls, options } = fakeGithub(({ method }) => (method === "PUT" ? { status: 403, body: { message: "Resource not accessible" } } : created));
    const result = await sendToGithub(report({ screenshots: [PNG] }), meta, options);
    assert.equal(result.status, "sent");
    assert.ok(calls.at(-1)!.body.body.includes("A screenshot could not be uploaded (GitHub answered 403: Resource not accessible)"));
  });

  it("uploads each screenshot under its own name and shows them in order", async () => {
    const { calls, options } = fakeGithub(() => created);
    const result = await sendToGithub(report({ screenshots: [JPG, PNG] }), meta, options);
    assert.deepEqual(calls.slice(0, 2).map((c) => c.path), ["/contents/screenshots/r1.jpg", "/contents/screenshots/r1-2.png"]);
    assert.match(calls[2].body.body, /## Screenshots\n\n!\[screenshot 1\]\(.*r1\.jpg\?raw=true\)\n\n!\[screenshot 2\]\(.*r1-2\.png\?raw=true\)/);
    assert.equal(result.screenshotUrls?.length, 2);
  });

  it("leaves the screenshots in the app when told to, and says so", async () => {
    const { calls, options } = fakeGithub(() => created);
    await sendToGithub(report({ screenshots: [PNG, JPG] }), meta, { ...options, screenshots: "off" });
    assert.deepEqual(calls.map((c) => c.path), ["/issues"]);
    assert.ok(calls[0].body.body.includes("_2 screenshots are kept with the report in the app._"));
  });

  it("sets labels, and creates the issue without them when GitHub refuses them", async () => {
    const accepted = fakeGithub(() => created);
    await sendToGithub(report(), meta, { ...accepted.options, labels: ["feedback"] });
    assert.deepEqual(accepted.calls.map((c) => c.body.labels), [["feedback"]]);

    const refused = fakeGithub(({ body }) => (body.labels ? { status: 403, body: {} } : created));
    const result = await sendToGithub(report(), meta, { ...refused.options, labels: ["feedback"] });
    assert.equal(result.status, "sent");
    assert.equal(refused.calls.length, 2);
  });

  it("gives up after the time it is given", async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => {
        const held = setTimeout(() => {}, 5_000);
        init.signal!.addEventListener("abort", () => { clearTimeout(held); reject(init.signal!.reason); });
      })) as unknown as typeof fetch;
    const result = await sendToGithub(report(), meta, { repo: "owner/repo", token: "test-token", timeoutMs: 20, fetch: hanging });
    assert.equal(result.status, "failed");
    assert.match(result.error!, /timeout/i);
  });

  it("reports GitHub's answer, or that it was not reached, without throwing", async () => {
    const { options } = fakeGithub(() => ({ status: 401, body: { message: "Bad credentials" } }));
    const refused = await sendToGithub(report(), meta, options);
    assert.equal(refused.status, "failed");
    assert.equal(refused.error, "GitHub answered 401: Bad credentials");

    const offline = await sendToGithub(report(), meta, { ...options, fetch: async () => { throw new Error("offline"); } });
    assert.equal(offline.error, "offline");
  });
});
