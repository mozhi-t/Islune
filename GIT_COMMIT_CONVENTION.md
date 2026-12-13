# Islune Git commit conventions

[简体中文](GIT_COMMIT_CONVENTION.zh-CN.md)

## Message format

```text
type(scope): English subject

English description
```

Every commit must include an English subject and an English description. Separate them with a blank line.

- Write `type` and `scope` in lowercase. Put the opening parenthesis immediately after the type and use exactly one space after the colon.
- After the `type(scope):` prefix, start with an imperative verb that identifies the kind of change, such as `Add` for a feature, `Fix` for a bug, or `Improve` for an optimization. Write a complete phrase that states what changed and identifies the affected feature, component, or workflow. Keep the subject to 50 characters, including the prefix, spaces, and punctuation. Omit the final period.
- Explain what changed in the description. Include the affected component, the trigger or location when relevant, and the resulting behavior. Use the official spelling of product names and technical identifiers.

## Description

- For a single change, write one detailed line in the description.
- For multiple closely related changes, write one bullet per change on its own line. Each bullet must state what changed and where or how it applies.
- Keep each commit focused on one goal. Split unrelated changes into separate commits and avoid combining changes across many areas, even when the changes are related.

For user-facing changes, lead with the new capability, the changed behavior, or the problem users no longer encounter. Include implementation details only when they help explain that outcome. Record verification steps and test results in the pull request or review notes. For a test-focused commit, describe the change in coverage.

## Platform boundaries

Commit Android and desktop changes separately. A commit may cover both applications only when every change applies identically to both. This rule covers source code, configuration, and tests.

Windows, Linux, and macOS ship the same desktop application. Work for those systems, including packaging, may share a desktop commit when it serves one goal.

Use the shared package or module scope for common code used by both applications.

## Types

| Type       | Use for                                                          | Common verbs                  |
| ---------- | ---------------------------------------------------------------- | ----------------------------- |
| `feat`     | New features or capabilities                                     | Add, introduce, integrate     |
| `fix`      | Bug fixes                                                        | Fix, prevent, restore         |
| `opt`      | Observable improvements in performance, usability, or appearance | Reduce, streamline, improve   |
| `refactor` | Structural changes that preserve external behavior               | Split, extract, merge, rename |
| `docs`     | Documentation changes                                            | Document, clarify, update     |
| `chore`    | Builds, dependencies, configuration, and maintenance             | Upgrade, configure, clean up  |

## Scopes

| Scope                               | Area                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `desktop`                           | `apps/desktop`, including the frontend and Rust backend                          |
| `desktop/<module>`                  | A desktop module such as `desktop/settings`, `desktop/tray`, or `desktop/plugin` |
| `mobile`                            | The Android application in `apps/mobile`                                         |
| `desktop/windows`, `mobile/android` | Narrower scopes for Windows desktop or Android work                              |
| `ui`                                | `packages/ui`                                                                    |
| `plugin-sdk`                        | `packages/plugin-sdk`                                                            |
| `plugin-protocol`                   | `packages/plugin-protocol`                                                       |
| `plugin-cli`                        | `packages/plugin-cli`                                                            |
| `repo`                              | Root-level documentation, tooling, CI, dependencies, and skills                  |

Use the scope of the package where the change belongs. For a narrower scope, use `package/module` with a slash. When one focused change spans several packages, use the scope of the primary affected package. Use `repo` for repository-wide work and the directory name for a new top-level scope.

## Examples

### One change

```text
fix(desktop/windows): Fix missing update progress

Keep completed plugin progress bars visible until the Windows batch update finishes.
```

### Multiple related changes

```text
feat(mobile/android): Add capture actions

- Add an Android launcher shortcut that opens the quick-capture editor.
- Restore unfinished capture text when Android recreates the editor activity.
```
