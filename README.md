# app-feedback

Bug reports and ideas sent from inside an app. The browser part collects what went wrong, the server part checks it and turns it into a GitHub issue.

The dialog, the route, sign-in, storage, deletion and all wording stay in the app. There are no runtime dependencies.

## Install

The package is **not on npm yet**. Install it from GitHub, locked to a commit. It is built during the install.

```json
"app-feedback": "git+https://github.com/foxstarius/app-feedback.git#<commit>"
```

The browser part also needs `html-to-image`. npm 12 and later must be told to allow git dependencies (`allow-git`).

## Server

```ts
import { cleanReport, sendToGithub } from "app-feedback/server";

const cleaned = cleanReport(body);
if (!cleaned.ok) return refuse(400, TEXTS[cleaned.code]);

const saved = await store.add(cleaned.report, user); // save first: GitHub may be down
const outcome = await sendToGithub(
  cleaned.report,
  { id: saved.id, createdAt: saved.createdAt, reporter: { name: user.name, role: user.role }, app: "my-app" },
  { repo: "owner/name", token, labels: ["feedback"], screenshots: "off" }
);
await store.setOutcome(saved.id, outcome);
```

- `cleanReport` clamps every field, keeps the newest diagnostics and drops the rest. The codes are `title-required`, `too-many-screenshots`, `screenshot-type` and `screenshot-too-large`. `maxScreenshotChars` lowers the limit per image.
- `sendToGithub` never throws. The outcome is `sent`, `failed` or `not-configured`.
- `labels` are left out if GitHub refuses them.
- `timeoutMs` is how long each call to GitHub may take, 20 seconds unless set. Lower it where the user waits for the answer.
- A report's `kind` is `problem`, `idea` or `other`, for an app that doesn't ask. Anything else counts as a problem.
- `branchFiles` are files that the screenshot branch starts with, for a host that must be told not to build it.
- `buildIssue` and `githubClient` can be used on their own.

## Browser

```ts
import { capturePage, getDiagnostics, installCapture } from "app-feedback/browser";

installCapture({ ignoreUrls: ["/api/feedback"], ignoreStatus: [401], onError: logOnServer }); // once, early

const screenshot = await capturePage({ include: (el) => !el.classList.contains("tooltip") }); // before the dialog opens
const { errors, console, requests } = getDiagnostics();
```

- The app must have `html-to-image` installed to use this part, or it won't build.
- `recordError` adds an error that the page caught itself, such as in an error boundary.
- `shrinkImage`, `readAsDataUrl` and `imageFiles` handle pasted, dropped and chosen images.

## Security and personal data

- **The token stays on the server.** Use a fine-grained token for one repository. With `screenshots: "off"` it needs write access to Issues only. The default, `"branch"`, also needs write access to Contents, which means that it can change code.
- **The report is untrusted text.** Diagnostics go in code blocks, but the title and description become Markdown in the issue. A person should read an issue before an agent gets it.
- **Nothing is masked.** Addresses with their query strings, console lines and screenshots can hold personal data. Show the user what will be sent.
- **Deleting a report in the app doesn't delete the issue** or the screenshots in GitHub.
- The app decides who may send, how often, and how large a request may be.

## Development

The server part is built as both an ES module and CommonJS, because Vercel (AWS Lambda) does not let a CommonJS server `require()` an ES module. `npm run test:package` checks that both load.

Needs Node 22.18 or later, which runs the tests' TypeScript directly.

```bash
npm install
npm run check
```

## Versions

Below 1.0, a new minor version (0.2) may change the API. A patch (0.1.1) doesn't.

## Licence

MIT, see [LICENSE](LICENSE). A personal project by Andreas Franzon, started in December 2026.
