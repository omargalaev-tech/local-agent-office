# Local Agent Office

A small, local-first browser dashboard for organizing explicitly submitted assistant tasks by specialist profile. It provides a queue, genuine process events in optional Codex mode, and results, without a separate hosted application or database. It is not a multi-agent training framework: specialist cards are prompt profiles, and tasks run one at a time.

## Run locally

Requires Node.js 20+ (24 recommended). No npm dependencies or API keys are needed for demo mode.

```sh
npm test
npm start
```

Open **http://127.0.0.1:4181**. Choose a specialist, enter a harmless example task and submit it. The clearly labelled demo validates the workflow but never invokes AI, spends credits, or claims to have analyzed the task. No demo data is preloaded.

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
- Task text, responses and status are kept in process memory, not persisted by this app; restarting loses them. It keeps at most 40 records and limits simultaneous work to one task.
- Real Codex execution is opt-in. The app does not expose a generic command runner, use shell interpolation, integrate external tools, or alter account credentials.
- No third-party artwork, fonts, JavaScript dependencies or attached personal data. UI is plain HTML, CSS and JavaScript.
- CLI event parsing is intentionally small; unknown event types are handled generically. Tasks time out after three minutes.
- Integration tests exercise the actual HTTP service in demo mode and test Codex argument and event handling without invoking the paid model. A live Codex task needs independent end-to-end testing by a consenting user.

## License and project status

Licensed under the [MIT License](LICENSE). This is an early independent project; no external adoption or usage statistics are claimed. It is not published to npm (the package remains marked private). This project is independent of OpenAI; Codex is an optional external tool.
