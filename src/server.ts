import type { FeedbackKind, Report, ReportError, ReportLogLine, ReportRequest } from "./report.ts";

export type * from "./report.ts";

export const SCREENSHOT_BRANCH = "bug-reports";
export const ISSUE_TITLE_PREFIX = "[Bug report]";
export const IDEA_TITLE_PREFIX = "[Feature request]";
export const OTHER_TITLE_PREFIX = "[Feedback]";
export const MAX_SCREENSHOTS = 3;

const LIMITS = {
  title: 200,
  description: 10_000,
  text: 2_000,
  stack: 6_000,
  url: 2_000,
  errors: 20,
  console: 50,
  requests: 30,
  /** 6 MB of image, as base64. */
  screenshotChars: (6 * 1024 * 1024 * 4) / 3,
  issueBody: 60_000,
};

const SCREENSHOT_PATTERN = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

export const isValidRepo = (repo: string): boolean => REPO_PATTERN.test(repo);

// ---------------------------------------------------------------- checking what the browser sent

/** Why a report was refused. The app words it, in its own language. */
export type RefusalCode = "title-required" | "too-many-screenshots" | "screenshot-type" | "screenshot-too-large";

export type Cleaned = { ok: true; report: Report } | { ok: false; code: RefusalCode };

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");

const optionalText = (value: unknown, max: number): string | undefined => text(value, max) || undefined;

const isNumber = (value: unknown): value is number => Number.isFinite(value);

/** The newest `max` entries, without the malformed ones. */
const list = <T>(value: unknown, max: number, map: (item: Fields) => T | null): T[] =>
  Array.isArray(value)
    ? value
        .slice(-max)
        .map((item) => (isFields(item) ? map(item) : null))
        .filter((item): item is T => item !== null)
    : [];

/** Checks and clamps a report from the browser, so that a runaway console cannot fill the database. */
export function cleanReport(body: unknown, options: { maxScreenshotChars?: number } = {}): Cleaned {
  const given = isFields(body) ? body : {};
  const title = text(given.title, LIMITS.title).trim();
  if (!title) return { ok: false, code: "title-required" };

  const screenshots: string[] = [];
  const maxChars = options.maxScreenshotChars ?? LIMITS.screenshotChars;
  const images: unknown[] = Array.isArray(given.screenshots) ? given.screenshots : [];
  if (images.length > MAX_SCREENSHOTS) return { ok: false, code: "too-many-screenshots" };
  for (const image of images) {
    if (typeof image !== "string") return { ok: false, code: "screenshot-type" };
    if (image.length > maxChars) return { ok: false, code: "screenshot-too-large" };
    if (!SCREENSHOT_PATTERN.test(image)) return { ok: false, code: "screenshot-type" };
    screenshots.push(image);
  }

  const viewport = isFields(given.viewport) ? given.viewport : {};
  return {
    ok: true,
    report: {
      kind: given.kind === "idea" || given.kind === "other" ? given.kind : "problem",
      title,
      description: text(given.description, LIMITS.description).trim(),
      url: text(given.url, LIMITS.url),
      userAgent: text(given.userAgent, 500),
      viewport:
        isNumber(viewport.width) && isNumber(viewport.height)
          ? { width: Math.round(viewport.width), height: Math.round(viewport.height) }
          : undefined,
      colorMode: optionalText(given.colorMode, 20),
      errors: list<ReportError>(given.errors, LIMITS.errors, (item) => {
        const message = text(item.message, LIMITS.text);
        return message
          ? {
              message,
              stack: optionalText(item.stack, LIMITS.stack),
              source: optionalText(item.source, 100),
              at: optionalText(item.at, 40),
            }
          : null;
      }),
      console: list<ReportLogLine>(given.console, LIMITS.console, (item) => {
        const message = text(item.message, LIMITS.text);
        return message ? { level: text(item.level, 10) || "log", message, at: optionalText(item.at, 40) } : null;
      }),
      requests: list<ReportRequest>(given.requests, LIMITS.requests, (item) =>
        typeof item.url === "string" && isNumber(item.status)
          ? {
              method: text(item.method, 10).toUpperCase() || "GET",
              url: text(item.url, LIMITS.url),
              status: item.status,
              message: optionalText(item.message, LIMITS.text),
              durationMs: isNumber(item.durationMs) ? Math.round(item.durationMs) : undefined,
              at: optionalText(item.at, 40),
            }
          : null
      ),
      screenshots,
    },
  };
}

// ---------------------------------------------------------------- the issue

/** A report as the app has stored it. Older ones may lack a kind or have their screenshots elsewhere. */
export type StoredReport = Omit<Report, "kind" | "screenshots"> & { kind?: FeedbackKind; screenshots?: string[] };

export interface ReportMeta {
  id: string;
  createdAt: Date | string;
  /** Whatever the app wants the issue to say. Anyone who can read the repository sees it. */
  reporter: { name: string; role?: string };
  /** Shown in the issue when set. Useful when several apps share a repository. */
  app?: string;
}

export interface UploadedScreenshots {
  urls: string[];
  errors: string[];
  /** How many were left in the app on purpose. */
  kept?: number;
}

/** A code block that the content cannot close, however many backticks it has. */
const fence = (content: string) => {
  const longestRun = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = "`".repeat(longestRun + 1);
  return `${ticks}\n${content}\n${ticks}`;
};

const details = (summary: string, content: string) =>
  `<details><summary>${summary}</summary>\n\n${content}\n\n</details>`;

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

const isoTime = (value: Date | string) => (typeof value === "string" ? value : value.toISOString());

const keptNote = (count: number) => `_${count === 1 ? "1 screenshot is" : `${count} screenshots are`} kept with the report in the app._`;

const WORDING: Record<FeedbackKind, { prefix: string; heading: string }> = {
  problem: { prefix: ISSUE_TITLE_PREFIX, heading: "What happened" },
  idea: { prefix: IDEA_TITLE_PREFIX, heading: "What it would help with" },
  other: { prefix: OTHER_TITLE_PREFIX, heading: "What they wrote" },
};

export function buildIssue(
  report: StoredReport,
  meta: ReportMeta,
  screenshots: UploadedScreenshots = { urls: [], errors: [] }
): { title: string; body: string } {
  const { prefix, heading } = WORDING[report.kind ?? "problem"];
  const host = hostOf(report.url);
  const title = `${prefix} ${report.title}${host ? ` (${host})` : ""}`.slice(0, 250);
  const { viewport } = report;

  const facts = [
    meta.app ? `**App:** ${meta.app}` : "",
    `**Reported by:** ${meta.reporter.name}${meta.reporter.role ? ` (${meta.reporter.role})` : ""}`,
    `**When:** ${isoTime(meta.createdAt)}`,
    `**Page:** ${report.url || "unknown"}`,
    `**Browser:** ${report.userAgent || "unknown"}`,
    viewport ? `**Window:** ${viewport.width}×${viewport.height}${report.colorMode ? `, ${report.colorMode} mode` : ""}` : "",
    `**Report id:** \`${meta.id}\``,
  ].filter(Boolean);

  const { urls, errors, kept = 0 } = screenshots;
  const sections = [
    report.description ? `## ${heading}\n\n${report.description}` : "",
    facts.join("  \n"),
    urls.length
      ? `## ${urls.length === 1 ? "Screenshot" : "Screenshots"}\n\n${urls.map((url, i) => `![screenshot ${i + 1}](${url})`).join("\n\n")}`
      : "",
    errors.length
      ? `_${errors.length === 1 ? "A screenshot" : `${errors.length} screenshots`} could not be uploaded (${errors[0]}); kept with the report in the app._`
      : "",
    kept ? keptNote(kept) : "",
  ];

  if (report.errors.length) {
    const lines = report.errors
      .map((error) => `[${error.at ?? ""}] ${error.source ? `(${error.source}) ` : ""}${error.message}${error.stack ? `\n${error.stack}` : ""}`)
      .join("\n\n");
    sections.push(details(`Errors (${report.errors.length})`, fence(lines)));
  }
  if (report.requests.length) {
    const lines = report.requests
      .map((req) => `[${req.at ?? ""}] ${req.method} ${req.url} → ${req.status || "no response"}${req.durationMs !== undefined ? ` (${req.durationMs} ms)` : ""}${req.message ? `\n  ${req.message}` : ""}`)
      .join("\n");
    sections.push(details(`Failed requests (${report.requests.length})`, fence(lines)));
  }
  if (report.console.length) {
    const lines = report.console.map((line) => `[${line.at ?? ""}] ${line.level}: ${line.message}`).join("\n");
    sections.push(details(`Console (${report.console.length})`, fence(lines)));
  }

  let body = sections.filter(Boolean).join("\n\n");
  if (body.length > LIMITS.issueBody) {
    body = `${body.slice(0, LIMITS.issueBody)}\n\n_…cut; the full report is kept in the app._`;
  }
  return { title, body };
}

// ---------------------------------------------------------------- GitHub

export interface GithubTarget {
  /** "owner/name" */
  repo: string;
  token: string;
  /** Sent as User-Agent. */
  app?: string;
  /** How long to wait for each answer, 20 seconds unless set. */
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export class GithubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Calls to one repository, e.g. `github("GET", "/issues/7")`. Throws a `GithubError` when GitHub refuses. */
export const githubClient =
  ({ repo, token, app, timeoutMs = 20_000, fetch: fetchImpl = fetch }: GithubTarget) =>
  async (method: string, path: string, body?: unknown): Promise<any> => {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": app || "app-feedback",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new GithubError(response.status, `GitHub answered ${response.status}${data?.message ? `: ${data.message}` : ""}`);
    }
    return data;
  };

type Github = ReturnType<typeof githubClient>;

const refusedWith = (error: unknown, ...statuses: number[]) => error instanceof GithubError && statuses.includes(error.status);

/**
 * Screenshots go to their own orphan branch, so they never mix with the code.
 * The first upload creates the branch, later ones add a file to it.
 */
async function uploadScreenshot(github: Github, repo: string, name: string, dataUrl: string, branchFiles: Record<string, string>): Promise<string> {
  const match = SCREENSHOT_PATTERN.exec(dataUrl);
  if (!match) throw new Error("not a PNG or JPEG");
  const [, type, content] = match;
  const path = `screenshots/${name}.${type === "jpeg" ? "jpg" : "png"}`;
  const message = `Screenshot for bug report ${name}`;
  try {
    await github("PUT", `/contents/${path}`, { message, content, branch: SCREENSHOT_BRANCH });
  } catch (error) {
    if (!refusedWith(error, 404, 422)) throw error;
    const blob = await github("POST", "/git/blobs", { content, encoding: "base64" });
    const extra = Object.entries(branchFiles).map(([file, fileContent]) => ({ path: file, mode: "100644", type: "blob", content: fileContent }));
    const tree = await github("POST", "/git/trees", { tree: [{ path, mode: "100644", type: "blob", sha: blob.sha }, ...extra] });
    const commit = await github("POST", "/git/commits", { message, tree: tree.sha, parents: [] });
    await github("POST", "/git/refs", { ref: `refs/heads/${SCREENSHOT_BRANCH}`, sha: commit.sha });
  }
  return `https://github.com/${repo}/blob/${SCREENSHOT_BRANCH}/${path}?raw=true`;
}

export interface SendOptions extends Omit<GithubTarget, "app"> {
  /** The issue is created without them if GitHub refuses them. */
  labels?: string[];
  /**
   * "branch" (the default) commits the screenshots to the branch `bug-reports`, which needs a token that may write
   * to the repository's code. "off" leaves them in the app: then a token with write access to Issues is enough.
   */
  screenshots?: "branch" | "off";
  /** Files, path to content, that the screenshot branch starts with. For hosts that must be told not to build it. */
  branchFiles?: Record<string, string>;
}

/** What happened, for the app to store on the report. */
export interface Outcome {
  status: "sent" | "failed" | "not-configured";
  issueNumber?: number;
  issueUrl?: string;
  screenshotUrls?: string[];
  error?: string;
  /** ISO time. */
  attemptedAt: string;
}

const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** Creates a GitHub issue for the report. Never throws: a report that is saved must not fail because GitHub does. */
export async function sendToGithub(report: StoredReport, meta: ReportMeta, options: SendOptions | null): Promise<Outcome> {
  const attemptedAt = new Date().toISOString();
  if (!options?.repo || !options.token) return { status: "not-configured", attemptedAt };
  const { repo, labels = [], branchFiles = {} } = options;
  if (!isValidRepo(repo)) return { status: "failed", error: "The repository must be written as owner/name", attemptedAt };

  try {
    const github = githubClient({ repo, token: options.token, app: meta.app, timeoutMs: options.timeoutMs, fetch: options.fetch });
    const given = report.screenshots ?? [];
    const uploaded: UploadedScreenshots = { urls: [], errors: [] };
    if (options.screenshots === "off") {
      uploaded.kept = given.length;
    } else {
      const name = meta.id.replace(/[^\w-]/g, "-");
      // One after the other: the first upload may have to create the branch.
      for (const [index, dataUrl] of given.entries()) {
        try {
          uploaded.urls.push(await uploadScreenshot(github, repo, index === 0 ? name : `${name}-${index + 1}`, dataUrl, branchFiles));
        } catch (error) {
          uploaded.errors.push(messageOf(error, "upload failed"));
        }
      }
    }

    const issue = buildIssue(report, meta, uploaded);
    const created = labels.length
      ? await github("POST", "/issues", { ...issue, labels }).catch((error) => {
          if (!refusedWith(error, 403, 422)) throw error;
          return github("POST", "/issues", issue);
        })
      : await github("POST", "/issues", issue);
    return {
      status: "sent",
      issueNumber: created.number,
      issueUrl: created.html_url,
      screenshotUrls: uploaded.urls,
      attemptedAt,
    };
  } catch (error) {
    return { status: "failed", error: messageOf(error, "Could not reach GitHub"), attemptedAt };
  }
}
