import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  describeConsoleArgs, firstSmallEnough, getDiagnostics, imageFiles, installCapture, pushBounded, recordError, responseMessage, shortenUrl,
  type ImageAttempt,
} from "../src/browser.ts";

describe("what is collected", () => {
  it("keeps only the newest entries", () => {
    const list = [1, 2, 3];
    pushBounded(list, 4, 3);
    assert.deepEqual(list, [2, 3, 4]);
  });

  it("writes console arguments as one line", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.equal(describeConsoleArgs(["Failed:", new TypeError("x is undefined"), { a: 1 }]), 'Failed: TypeError: x is undefined {"a":1}');
    assert.equal(describeConsoleArgs([circular]), "[object Object]");
  });

  it("drops this app's origin from request URLs but keeps other hosts", () => {
    assert.equal(shortenUrl("https://app.example.com/api/items?x=1", "https://app.example.com"), "/api/items?x=1");
    assert.equal(shortenUrl("https://api.example.org/search", "https://app.example.com"), "https://api.example.org/search");
  });

  it("reads the server's error text from a response body", () => {
    assert.equal(responseMessage('{"success":false,"message":"Not found"}'), "Not found");
    assert.equal(responseMessage('{"error":"Not signed in"}'), "Not signed in");
    assert.equal(responseMessage('{"message":"first","error":"second"}'), "first");
    assert.equal(responseMessage("null"), undefined);
    assert.equal(responseMessage("<html>502 Bad Gateway</html>"), undefined);
    assert.equal(responseMessage("upstream timed out"), "upstream timed out");
    assert.equal(responseMessage(undefined), undefined);
  });
});

describe("installCapture", () => {
  it("does nothing outside a browser", () => {
    const before = console.error;
    installCapture();
    assert.equal(console.error, before);
  });

  // The page is patched once and for all, so everything about it is in one test.
  it("collects errors, console lines and failed requests, and honours the options", async () => {
    const listeners: Record<string, (event: any) => void> = {};
    const answers: Record<string, () => Response> = {
      "/ok": () => new Response("fine"),
      "/broken": () => new Response('{"message":"boom"}', { status: 500 }),
      "/signed-out": () => new Response("{}", { status: 401 }),
      "/api/feedback": () => new Response("{}", { status: 500 }),
    };
    class FakeXhr {
      status = 503;
      responseType = "";
      responseText = "busy";
      done: (() => void)[] = [];
      open(_method: string, _url: string) {}
      send() { this.done.forEach((listener) => listener()); }
      addEventListener(_name: string, listener: () => void) { this.done.push(listener); }
    }
    const window = {
      location: { origin: "https://app.example.com" },
      addEventListener: (name: string, listener: (event: any) => void) => { listeners[name] = listener; },
      fetch: async (url: string) => {
        if (!answers[url]) throw new TypeError("Failed to fetch");
        return answers[url]();
      },
    };
    const quiet = { error: console.error, warn: console.warn };
    console.error = console.warn = () => {};
    Object.assign(globalThis, { window, XMLHttpRequest: FakeXhr });
    try {
      const seen: string[] = [];
      installCapture({
        ignoreUrls: ["/api/feedback"],
        ignoreStatus: [401],
        onError: (error) => { seen.push(error.source); throw new Error("the app's own logging failed"); },
      });
      const patched = console.error;
      installCapture();
      assert.equal(console.error, patched, "installed once");

      console.error("bad", 1);
      console.warn("careful");
      listeners.error({ error: new TypeError("x is undefined") });
      listeners.unhandledrejection({ reason: "refused" });
      recordError(new Error("caught"), "error boundary");

      const response = await window.fetch("/broken");
      assert.equal(await response.text(), '{"message":"boom"}', "the app can still read the answer");
      for (const url of ["/ok", "/signed-out", "/api/feedback"]) await window.fetch(url);
      await assert.rejects(window.fetch("/unreachable"), /Failed to fetch/);
      const xhr = new FakeXhr();
      xhr.open("post", "/xhr");
      xhr.send();

      const { errors, console: lines, requests } = getDiagnostics();
      assert.deepEqual(errors.map((e) => e.message), ["TypeError: x is undefined", "Error: refused", "Error: caught"]);
      assert.deepEqual(seen, ["window.onerror", "unhandled promise", "error boundary"]);
      assert.deepEqual(lines.map((l) => `${l.level} ${l.message}`), ["error bad 1", "warn careful"]);
      assert.deepEqual(requests.map((r) => [r.method, r.url, r.status, r.message]), [
        ["GET", "/broken", 500, "boom"],
        ["GET", "/unreachable", 0, "Failed to fetch"],
        ["POST", "/xhr", 503, "busy"],
      ]);
    } finally {
      Object.assign(console, quiet);
    }
  });
});

describe("images", () => {
  const attempts: ImageAttempt[] = [
    { maxWidth: 1600, quality: 0.8 },
    { maxWidth: 1200, quality: 0.6 },
    { maxWidth: 800, quality: 0.5 },
  ];

  it("stops at the first encoding under the limit", () => {
    const tried: number[] = [];
    const result = firstSmallEnough(attempts, ({ maxWidth }) => { tried.push(maxWidth); return "x".repeat(maxWidth); }, 1300);
    assert.equal(result.length, 1200);
    assert.deepEqual(tried, [1600, 1200]);
  });

  it("falls back to the smallest encoding when none fits", () => {
    assert.equal(firstSmallEnough(attempts, ({ maxWidth }) => "x".repeat(maxWidth), 100).length, 800);
  });

  it("keeps image files and drops text and other files", () => {
    const png = new File(["a"], "shot.png", { type: "image/png" });
    const pdf = new File(["b"], "doc.pdf", { type: "application/pdf" });
    const textItem = { kind: "string", getAsFile: () => null } as unknown as DataTransferItem;
    const imageItem = { kind: "file", getAsFile: () => png } as unknown as DataTransferItem;
    assert.deepEqual(imageFiles([textItem, imageItem]), [png]);
    assert.deepEqual(imageFiles([png, pdf]), [png]);
  });
});
