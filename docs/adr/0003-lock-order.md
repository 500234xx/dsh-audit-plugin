---
status: Accepted
date: 2026-11-16
---

# 0003 — 写锁顺序

## 状态

已接受（2026-11-16）

## 背景

删除、导出、保存 Word 与任务写入之间存在跨模块锁：`WordExporter`、
`AuditService`、`RunStore`、`LaunchStore`。`createNewDocument` 会嵌套获取
exporter -> service 锁；删除通过 `cleanupTask` 先拿 exporter 锁再进入 service 与
run 删除。

## 决定

固定顺序：**exporter -> service -> runs -> launches(`pending`)**。

- 任何新代码不得反向获取（例如先拿 runs 再等 exporter）。
- 删除必须继续走 `exporter.cleanupTask(...)`，不得绕过。
- 需要同时持有多把锁的操作，只允许在已有顺序内嵌套。
- `KeyedWrites` 是进程内锁；跨进程写同一任务目录不在支持范围内。

## 后果

- 删除与 Word 写入可串行化，避免“删除后又被写回”。
- 新增跨模块操作时，先画锁路径；必要时在 `task-document-delete-check` 增加顺序断言。
