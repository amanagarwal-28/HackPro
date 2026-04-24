# Ghost-Commit

Bleed a completed source tree into a git repo over hours with human-like cadence.

## Install

```bash
cd ghost-commit
npm install
npm link   # optional, exposes `ghost-commit` globally
```

## Usage

```bash
ghost-commit --source=/path/to/finished-code --target=/path/to/empty-repo
```

Full options:

```bash
ghost-commit --source=<dir> --target=<repo> \
  --branch=main --remote=origin --push=true \
  --speed=1 --max-files=3
```

Flags:

| Flag | Default | Meaning |
|------|---------|---------|
| `--source` | required | dir containing completed code |
| `--target` | required | existing git repo (must be clean) |
| `--branch` | current HEAD | branch to commit/push on |
| `--remote` | `origin` | remote name |
| `--push` | `true` | push after each commit |
| `--dry-run` | `false` | plan only, no writes |
| `--speed` | `1` | delay multiplier (0.1 for fast test) |
| `--resume` | `false` | resume from saved state |
| `--max-files` | `3` | max files per commit |

## How it works

1. **Analyzer** walks `source`, diffs against `target` by SHA1, buckets changed files into priority 1–5 (config → utils → shared → features → docs), then clusters same-dir same-priority files into commits of up to N files.
2. **Timing** gives each cluster a delay:
   - big add (>=40 LOC) → 2–5 min
   - small (<10 LOC) → 1–2 min
   - mid → scales 1.5→4 min
   - every 4–7 commits → 15–30 min coffee break
   - ±20% jitter on every value
3. **Executor** copies files, stages, commits with a conventional-style message, pushes, then sleeps. Writes `.ghostcommit-state.json` after each commit for resume.
4. **Safety**: DNS check before push, pull --rebase on non-fast-forward, abort rebase on conflict and skip that cycle, never force-push.

## Quick smoke test

```bash
mkdir -p /tmp/gc-src/src/components /tmp/gc-src/src/utils
echo '{"name":"demo"}' > /tmp/gc-src/package.json
echo 'export const x=1' > /tmp/gc-src/src/utils/x.js
echo 'export const Btn=()=>null' > /tmp/gc-src/src/components/Btn.jsx
echo '# demo' > /tmp/gc-src/README.md

mkdir -p /tmp/gc-dst && cd /tmp/gc-dst && git init && git commit --allow-empty -m init

ghost-commit --source=/tmp/gc-src --target=/tmp/gc-dst --push=false --speed=0.01
```

Speed 0.01 runs full timeline in seconds. Watch the dashboard, inspect `git log`.

## Authenticity checklist

- Priority ordering mimics scaffold → primitives → shared → features → docs
- Cluster cap keeps commits small and focused
- Jitter + re-rolled fatigue bucket prevent mechanical cadence fingerprints
- Conventional Commit prefixes (`feat:`, `ui:`, `chore:`, `docs:`, `test:`)
- No `--amend`, no force-push, clean history

## Known gaps / extensions

- No time-of-day gating (could skip 00:00–07:00)
- No simulated "fix" follow-up commits after `feat:`
- Renames/deletes treated as add; extend `analyzer.js` for deletions
- Per-file LOC weighting inside a cluster currently averaged
