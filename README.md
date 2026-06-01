# pi-file-chat-tracer

Global Pi package for aligning conversation-tree exploration with git file-state checkpoints.

## What it provides

Extension commands:

- `/trace-explore <idea>`: create `exp/<idea>` branch and start anchor.
- `/trace-checkpoint <name> | <reason>`: commit current file state and link to current Pi leaf.
- `/trace-status`: show branch, HEAD, dirty count, recent anchors.
- `/trace-restore <commit>`: confirmed `git reset --hard <commit>`.

Agent tools:

- `tracer_checkpoint`: rate-limited milestone checkpoint.
- `tracer_status`: inspect current anchors.

Skill:

- `file-chat-tracer`: workflow for merge/cherry-pick/reset/lesson-only decisions.

## Safety policy

- No autonomous reset.
- No autonomous branch switching except explicit `/trace-explore` user command.
- Agent checkpoint tool is rate-limited and requires a meaningful reason.
- Tracer records are stored under `.git/pi-tracer/records.jsonl`, so they do not dirty the worktree.

## Recommended flow

```text
/trace-explore new-idea
# let agent explore
/trace-checkpoint milestone | why it matters
# use /tree if context is polluted
/trace-status
# choose: merge, cherry-pick, reset, or keep only lessons
```
