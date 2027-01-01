# Changelog

## 0.2.0

- Explicit task cancellation for queued and active tasks, with a cancelling state until local process exit.
- FIFO positions, queue capacity, status filters, cancellation counts, partial-output labels and a clearly marked demo sample.
- Incremental JSONL parsing, output and result bounds, duplicate assistant-message handling, timeout escalation, and queue pause if termination is unconfirmed.
- Actual child-process integration tests using a local mock executable; no Codex account or paid model invoked.
- Expanded usage, troubleshooting, safety and contribution documentation.

## 0.1.0

- Local browser dashboard with five specialist profiles, in-memory task history, demo mode and opt-in read-only Codex execution.
- Initial HTTP integration and event parsing tests.
