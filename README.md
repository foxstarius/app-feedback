# app-feedback

Bug reports and ideas sent from inside an app. The browser part collects what went wrong, the server part checks it and turns it into a GitHub issue.

The dialog, the route, sign-in, storage, deletion and all wording stay in the app. There are no runtime dependencies.

A private project by Andreas Franzon, started in December 2026. Not published, and no licence is given.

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
- `branchFiles` are files that the screenshot branch starts with, for a host that must be told not to build it.
- `buildIssue` and `githubClient` can be used on their own.

## Browser

```ts
import { capturePage, getDiagnostics, installCapture } from "app-feedback/browser";

installCapture({ ignoreUrls: ["/api/feedback"], ignoreStatus: [401], onError: logOnServer }); // once, early

const screenshot = await capturePage({ include: (el) => !el.classList.contains("tooltip") }); // before the dialog opens
const { errors, console, requests } = getDiagnostics();
```

- The app must have `html-to-image` installed to use this part.
- `recordError` adds an error that the page caught itself, such as in an error boundary.
- `shrinkImage`, `readAsDataUrl` and `imageFiles` handle pasted, dropped and chosen images.

## Security and personal data

- **The token stays on the server.** Use a fine-grained token for one repository. With `screenshots: "off"` it needs write access to Issues only. The default, `"branch"`, also needs write access to Contents, which means that it can change code.
- **The report is untrusted text.** Diagnostics go in code blocks, but the title and description become Markdown in the issue. A person should read an issue before an agent gets it.
- **Nothing is masked.** Addresses with their query strings, console lines and screenshots can hold personal data. Show the user what will be sent.
- **Deleting a report in the app doesn't delete the issue** or the screenshots in GitHub.
- The app decides who may send, how often, and how large a request may be.

## Using it in an app

```bash
npm pack
```

Put the file in the app, for example in `vendor/`, and depend on it:

```json
"app-feedback": "file:vendor/app-feedback-0.1.0.tgz"
```

The build needs no token. In a Dockerfile, copy the file before the install step. Give every change a new version number, since a package manager may otherwise use an old file from its cache.

## Development

Needs Node 22.18 or later, which runs the tests' TypeScript directly.

```bash
npm install
npm run check
```
