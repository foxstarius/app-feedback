import type { ReportError, ReportLogLine, ReportRequest } from "./report.ts";

export type * from "./report.ts";

// ---------------------------------------------------------------- errors, console and failed requests

export type CapturedError = ReportError & { source: string; at: string };
export type CapturedLogLine = ReportLogLine & { level: "error" | "warn"; at: string };
export type CapturedRequest = ReportRequest & { durationMs: number; at: string };

export interface CaptureOptions {
  /** Requests whose address contains one of these are left out. Give at least the address the report is sent to. */
  ignoreUrls?: string[];
  /** Answers that are not failures in this app, e.g. 401 where that only means signed out. */
  ignoreStatus?: number[];
  /** Called for every error, for an app that also logs them on its server. */
  onError?: (error: CapturedError) => void;
}

const MAX_ERRORS = 20;
const MAX_CONSOLE = 50;
const MAX_REQUESTS = 30;
const MAX_TEXT = 2000;

const errors: CapturedError[] = [];
const consoleLines: CapturedLogLine[] = [];
const requests: CapturedRequest[] = [];
let options: CaptureOptions = {};
let installed = false;

const timestamp = () => new Date().toISOString();

export function pushBounded<T>(list: T[], item: T, max: number) {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}

/** Console arguments as one readable line: errors with their message, objects as JSON. */
export function describeConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      if (typeof arg === "string") return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ")
    .slice(0, MAX_TEXT);
}

/** A request URL without its origin when it is this app's server, so reports stay short. */
export function shortenUrl(url: string, origin: string): string {
  try {
    const parsed = new URL(url, origin);
    return (parsed.origin === origin ? `${parsed.pathname}${parsed.search}` : parsed.href).slice(0, MAX_TEXT);
  } catch {
    return url.slice(0, MAX_TEXT);
  }
}

/** The server's own error text from a JSON (`message` or `error`) or text response body, if any. */
export function responseMessage(body: unknown): string | undefined {
  if (typeof body !== "string" || !body) return undefined;
  try {
    const parsed = JSON.parse(body);
    const message = [parsed?.message, parsed?.error].find((value) => typeof value === "string");
    return message?.slice(0, MAX_TEXT);
  } catch {
    return body.trim().startsWith("<") ? undefined : body.slice(0, 300);
  }
}

/** Adds an error that the page itself has caught, e.g. in an error boundary. */
export function recordError(error: unknown, source: string) {
  const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : describeConsoleArgs([error]));
  const captured = { message: `${err.name}: ${err.message}`.slice(0, MAX_TEXT), stack: err.stack, source, at: timestamp() };
  pushBounded(errors, captured, MAX_ERRORS);
  try {
    options.onError?.(captured);
  } catch {
    // An error here would be captured as a new error, and so on without end.
  }
}

function recordRequest(method: string, url: string, status: number, startedAt: number, message?: string) {
  if (options.ignoreStatus?.includes(status) || options.ignoreUrls?.some((ignored) => url.includes(ignored))) return;
  pushBounded(
    requests,
    { method: method.toUpperCase(), url: shortenUrl(url, window.location.origin), status, message, durationMs: Math.round(performance.now() - startedAt), at: timestamp() },
    MAX_REQUESTS
  );
}

function patchConsole() {
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      pushBounded(consoleLines, { level, message: describeConsoleArgs(args), at: timestamp() }, MAX_CONSOLE);
      original(...args);
    };
  }
}

function patchXhr() {
  const proto = XMLHttpRequest.prototype;
  const open = proto.open;
  const send = proto.send;
  const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();

  proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    meta.set(this, { method, url: String(url) });
    return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof proto.open;

  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const startedAt = performance.now();
    this.addEventListener("loadend", () => {
      const info = meta.get(this);
      if (!info || (this.status > 0 && this.status < 400)) return;
      const text = this.responseType === "" || this.responseType === "text" ? this.responseText : undefined;
      recordRequest(info.method, info.url, this.status, startedAt, this.status === 0 ? "No response (network error, timeout or cancelled)" : responseMessage(text));
    });
    return send.call(this, body);
  };
}

function patchFetch() {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const startedAt = performance.now();
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const url = input instanceof Request ? input.url : String(input);
    try {
      const response = await original(input, init);
      if (response.status >= 400) {
        const text = await response.clone().text().catch(() => undefined);
        recordRequest(method, url, response.status, startedAt, responseMessage(text));
      }
      return response;
    } catch (error) {
      recordRequest(method, url, 0, startedAt, error instanceof Error ? error.message : "Network error");
      throw error;
    }
  };
}

/**
 * Keeps the latest errors, console warnings and failed requests in memory, so a report can include them.
 * Nothing leaves the page until the app sends a report. Does nothing outside a browser, or the second time.
 */
export function installCapture(given: CaptureOptions = {}) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  options = given;
  patchConsole();
  patchXhr();
  patchFetch();
  window.addEventListener("error", (event) => recordError(event.error ?? event.message, "window.onerror"));
  window.addEventListener("unhandledrejection", (event) => recordError(event.reason, "unhandled promise"));
}

export function getDiagnostics(): { errors: CapturedError[]; console: CapturedLogLine[]; requests: CapturedRequest[] } {
  return { errors: [...errors], console: [...consoleLines], requests: [...requests] };
}

// ---------------------------------------------------------------- images

export const MAX_IMAGES = 3;

/** Three images of this size stay under a request limit of 1 MB, which is common in front of a server. */
export const MAX_IMAGE_DATA_URL = 300_000;

const ATTEMPTS = [
  { maxWidth: 1600, quality: 0.8 },
  { maxWidth: 1400, quality: 0.7 },
  { maxWidth: 1200, quality: 0.6 },
  { maxWidth: 1000, quality: 0.5 },
  { maxWidth: 800, quality: 0.5 },
];

export type ImageAttempt = (typeof ATTEMPTS)[number];

/** The first encoding small enough, or the smallest one tried when none is. */
export function firstSmallEnough(attempts: ImageAttempt[], encode: (attempt: ImageAttempt) => string, max = MAX_IMAGE_DATA_URL): string {
  let smallest = "";
  for (const attempt of attempts) {
    const encoded = encode(attempt);
    if (encoded.length <= max) return encoded;
    if (!smallest || encoded.length < smallest.length) smallest = encoded;
  }
  return smallest;
}

const unreadable = () => new Error("The image could not be read");

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(unreadable());
    image.src = src;
  });

export const readAsDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(unreadable());
    reader.readAsDataURL(blob);
  });

/** Any image (a pasted retina PNG, a file) as a JPEG small enough to send with the report. Rejects when it cannot be read. */
export async function shrinkImage(src: string): Promise<string> {
  const image = await loadImage(src);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw unreadable();

  return firstSmallEnough(ATTEMPTS, ({ maxWidth, quality }) => {
    const scale = Math.min(1, maxWidth / image.naturalWidth);
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    // JPEG has no transparency; a transparent PNG would otherwise turn black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  });
}

/** The images among pasted, dropped or chosen files. */
export const imageFiles = (items: Iterable<DataTransferItem | File>): File[] =>
  Array.from(items)
    .map((item) => (item instanceof File ? item : item.kind === "file" ? item.getAsFile() : null))
    .filter((file): file is File => Boolean(file && file.type.startsWith("image/")));

const MAX_PAGE_WIDTH = 1600;

/**
 * A JPEG of the visible page, or null when the browser cannot render it. Take it before the dialog opens.
 * `include` decides which elements are drawn; return false for tooltips and the like. Needs the package html-to-image.
 */
export async function capturePage({ include }: { include?: (element: HTMLElement) => boolean } = {}): Promise<string | null> {
  try {
    const { toJpeg } = await import("html-to-image");
    const width = window.innerWidth;
    const height = window.innerHeight;
    const captured = await toJpeg(document.body, {
      quality: 0.75,
      width,
      height,
      pixelRatio: Math.min(1, MAX_PAGE_WIDTH / width),
      backgroundColor: getComputedStyle(document.body).backgroundColor || "#ffffff",
      style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)` },
      skipFonts: true,
      filter: (node) => !include || !(node instanceof HTMLElement) || include(node),
    });
    return await shrinkImage(captured).catch(() => captured);
  } catch (error) {
    console.warn("Could not capture a screenshot for the report", error);
    return null;
  }
}
