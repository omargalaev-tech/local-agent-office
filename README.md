# Local Agent Office

A small, local-first browser dashboard for organizing explicitly submitted assistant tasks by specialist profile. It provides a bounded FIFO queue, cancellation, genuine process events in optional Codex mode, and results, without a separate hosted application or database. It is not a multi-agent training framework: specialist cards are prompt profiles, and tasks run one at a time.

## Run locally

Requires Node.js 20+ (24 recommended). No npm dependencies or API keys are needed for demo mode.

```sh
npm test
npm start
```

Open **http://127.0.0.1:4181**. Choose a specialist and enter a harmless example task, or select **Load demo example**. The sample fills the editor but never submits automatically. Select **Submit task** to exercise the queue. The clearly labelled demo never invokes AI, spends credits, or claims to have analyzed the task.

## Using the queue

1. Select the profile and write the task. The prompt counter shows the 4,000-character limit.
2. Submit explicitly. Up to five tasks may be active (one executing, with others waiting). Queued cards display their position.
3. Filter **All**, **Active** or **Finished**. Expand **Result** to read the response; a failed or cancelled task may show clearly marked partial output.
4. Use **Cancel task** on a queued task to stop it before launch. Running tasks show **Cancelling** until the local child process exits. Cancellation does not refund usage already spent. On Windows only the direct CLI child is signalled; child/remote work may still continue. On POSIX, the child process group is signalled while the child remains active. Cancellation is not a guarantee of undoing actions.
5. The app attempts termination after three minutes or excessive protocol output. If termination cannot be confirmed after escalation, the queue pauses rather than launching overlapping work. Inspect the local process before restarting.

To choose a different loopback port, set OFFICE_PORT (default 4181). Use the exact URL printed by the server, not a network address.

## Optional Codex execution

Optional: install and authenticate the official [Codex CLI](https://developers.openai.com/codex/cli/) separately. Ensure your version supports the flags in `server.js` (`codex exec --help` and `codex --help`).

Choose a non-sensitive workspace. Do not expose this service on a network or forward its port. Codex may send context from your selected workspace or prompt to the configured model provider; use your normal account and permissions. Every submitted Codex task uses the normal Codex allowance. No “free credit” or limit bypass is provided.

PowerShell:
```powershell
$env:OFFICE_MODE = 'codex'
$env:OFFICE_WORKSPACE = (Get-Location).Path
# If Codex isn't directly executable on PATH:
# $env:CODEX_BIN = 'C:\path\to\codex.exe'
npm start
```

macOS/Linux:
```sh
OFFICE_MODE=codex OFFICE_WORKSPACE="$PWD" npm start
```

Set `CODEX_BIN` to an executable (on Windows, a native codex.exe rather than a shell wrapper) if needed. The executable is launched without a shell. The CLI runs with read-only sandbox and no approval escalation, using JSONL events; the dashboard never reports invented percentages. Codex's own config, credentials, and network behavior still apply. The selected workspace is not guaranteed to be the only readable directory under every CLI environment. Do not use a workspace containing confidential material.

## Design and limitations

- Local loopback-only server; verified host, origin and random request token protect task submission.
- Task text, responses and status are kept in process memory, not persisted by this app; restarting loses them. It keeps at most 40 records and limits simultaneous work to one task. The server handles Ctrl+C/SIGTERM by cancelling queued work and attempting to stop an active child before closing.
- Real Codex execution is opt-in. The app does not expose a generic command runner, use shell interpolation, integrate external tools, or alter account credentials.
- No third-party artwork, fonts, JavaScript dependencies or attached personal data. UI is plain HTML, CSS and JavaScript.
- The process reads JSONL incrementally, preserves UTF-8 bytes across chunks, ignores malformed/unknown and oversized lines, and deduplicates completed assistant messages with IDs. It caps a protocol line at 256 KiB, total stdout at 4 MiB and displayed assistant text at 20,000 characters.
- No raw command logs or private reasoning events are displayed.

## Local API

- GET /api/config provides mode, profiles, maximum pending count and a random request token.
- GET /api/queue returns the latest task list and whether the queue is paused. GET /api/tasks remains a task-list-only endpoint.
- POST /api/tasks accepts exactly the agent ID and task text.
- POST /api/tasks/{id}/cancel accepts an empty JSON object; queued cancellation is immediate and active cancellation is asynchronous.
- A POST must originate from the exact local loopback origin, use JSON content type and include the per-process X-Office-Token. No CORS access is provided. Only static allowlisted files are served.

## Testing

The npm test command exercises the actual HTTP service, submission and cancellation, queue bounds, invalid requests, event parsing, and the optional runner real child-process path with a **synthetic mock executable fixture**. The fixture emits fake protocol events explicitly for testing; it is never used in normal execution. Tests check success, duplicate messages, malformed/oversized events, output truncation, cancellation, timeout, nonzero exit and output flooding. No model or credentials are required.

A live Codex task still needs independent end-to-end testing by a consenting user. The tests do not establish sandbox guarantees across every OS or Codex version and do not claim remote cancellation.

## Roadmap

Issues and contributions are welcome: report reproducible behavior, include your Node/Codex versions and OS, and redact any task text, credentials, or personal paths. Useful next steps include optional export of selected results, cross-platform process-tree cancellation testing, per-profile task templates and a browser-level accessibility test. These are proposed extensions, not implemented features.

## License and project status

Licensed under the [MIT License](LICENSE). This is an early independent project; no external adoption or usage statistics are claimed. It is not published to npm (the package remains marked private). This project is independent of OpenAI; Codex is an optional external tool.
