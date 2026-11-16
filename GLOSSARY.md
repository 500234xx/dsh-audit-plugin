# Glossary

Use these terms exactly in issue titles, tests, and UI copy.

- **审计任务 (run)** — durable local task owned by `%LOCALAPPDATA%\DSH\audit-desktop`
  plus its `审计成果/<run-id>` and `审计资料/<run-id>` directories under the
  project workspace. Survives native-session removal.
- **原生会话 (native session)** — DSH conversation that can be archived, cleared
  or migrated. A companion of a run, never its owner.
- **工作区 (workspace)** — DSH workspace registration (id + path). The id can be
  stale after reinstall; resolve by path before creating a session.
- **待继续任务 (prepared launch)** — staged metadata in `launches/pending.json`
  describing files, model, workspace and identity before/while a native prompt is
  admitted. Not a task until a run exists.
- **上传收据 (receipt)** — in-memory native file-upload receipt. Invalid after a
  host restart or session loss; the attachment bytes may still exist, but the
  user must reselect the original file.
- **成果 (result)** — `result.json` plus generated/edited DOCX. Durable.
- **后台同步错误 (sync error)** — a refresh/poll failure. Must never replace a
  foreground action error.
- **前台错误 (action error)** — the result of an explicit user action. Shown in
  the page footer, dismissible, carries a retry affordance.
- **锁序 (lock order)** — exporter -> service -> runs -> launches(`pending`).
  Never invert; see `docs/adr/0003-lock-order.md`.
- **冻结范围 (frozen scope)** — checklist rows confirmed for one run; changing it
  requires a new task, never a migration of an existing result.
