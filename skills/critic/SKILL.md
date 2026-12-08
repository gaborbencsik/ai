---
name: critic
description: Run an independent Viktor-style review in a fresh Herdr Pi session. Use whenever the user asks to review, inspect, assess, validate, critique, or check whether something is good enough, and automatically after completing a substantial implementation, migration, refactor, architecture change, rollout, or other high-impact task that needs readiness assessment. Also use for Viktor review, adversarial review, pre-sign-off gates, and assumption challenges. Not for implementation itself, trivial edits, simple factual checks, or general explanation without a review target.
compatibility: Requires HERDR_ENV=1, Herdr, Pi, and the openai/gpt-5.6-sol model.
---

# Critic

Build the worker request from the current Viktor definition:

```bash
node "$HOME/.agents/skills/critic/scripts/build-critic-prompt.mjs" \
  --task "<review request>" --cwd "$PWD"
```

The script path is relative to this skill, never the reviewed project. For multiline input, use `--task-file` or `--stdin`. Parse stdout as JSON, then call `herdr_delegate` with its `agent`, `agentArgs`, `cwd`, `closeOnSuccess`, `onBlocked`, and `prompt` fields unchanged.

The generated worker is a fresh Pi session with:

- `openai/gpt-5.6-sol`
- `xhigh` thinking
- only `read` and `bash` tools
- no extensions or skills
- Viktor's live `~/.pi/agents/viktor.md` contract

`bash` is not an OS-enforced read-only boundary. Review only trusted worktrees, record `git status --short` before and after delegation, and use `skippy-sandbox` for untrusted code.

Return the critic's response without softening, rewriting, or silently fixing findings.

If delegation returns `blocked`, relay its question and keep that critic pane alive. After the user answers, send the answer to the same agent, wait, harvest the critique, then stop it; stop it immediately only if the user abandons the review.

If delegation returns `TIMEOUT` or `NOT_STARTED` with a pane ID, inspect only that owned agent: harvest `recent-unwrapped` output when idle/done; wait once when working; follow the same keep-alive continuation when blocked. Stop the critic after output recovery, terminal failure, or abandonment so failed delegation cannot leak a pane. If no usable response exists, report the exact error. Never substitute another model or an inline review.
