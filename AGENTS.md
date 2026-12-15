# Repository Guidelines

## Project Structure

- `apps/desktop/src/` contains the React interface. Tauri commands and Rust services live in `apps/desktop/src-tauri/src/`. Desktop icons are in `apps/desktop/src-tauri/icons/`.
- `apps/mobile/` contains the [Android client](apps/mobile/README.md).
- `packages/ui/` provides shared components and fonts. `packages/plugin-*/` contains the plugin protocol, SDK, and CLI.
- `plugins/examples/` contains sample plugins. Submit official plugin changes to [Islune-plugins](https://github.com/mozhi-t/Islune-plugins).

## Development and Build Commands

Use Node.js 24+, pnpm 12.6.0, and stable Rust. Install the [platform dependencies](docs/build-and-package.md), then run commands from the repository root.

- `pnpm install --frozen-lockfile` installs pinned dependencies.
- `pnpm run doctor` checks the Windows toolchain.
- `pnpm dev` starts the desktop app. Use `pnpm dev:web` for UI previews only.
- `pnpm check` runs type checks, Vitest, and the frontend production build.
- `pnpm build:desktop` builds the desktop installer. Configure the signed official plugin bundle first.

## Coding Style

Use strict TypeScript, two-space indentation, PascalCase React components, and camelCase functions. Prettier uses single quotes, trailing commas, and a 100-column print width. Run `pnpm format:check`.

Before editing UI components, consult HeroUI v3 documentation and examples through HeroUI React MCP. Reuse `@islune/ui` components and follow [DESIGN.md](DESIGN.md).

Use four-space indentation and snake_case functions in Rust. Run `pnpm format:rust` and `pnpm lint:rust` for rustfmt and Clippy checks.

## Testing

Add regression tests for changed behavior. Vitest discovers `*.test.ts` under `apps/`, `packages/`, `plugins/`, and `tests/`. Run `pnpm test` for unit tests and `pnpm test:rust` for Rust workspace tests.

Use `pnpm test:e2e` for Playwright specs in `tests/e2e/browser/*.spec.ts`. For native Windows behavior, follow the [driver setup](DEVELOPMENT.md) and run `pnpm test:desktop:windows`. Keep test data isolated from personal databases.

## Commits and Pull Requests

Create a branch from `dev` before editing, such as `feat/tray-shortcuts` or `fix/tray-restore`. Target `dev` in your PR.

Follow the [commit convention](GIT_COMMIT_CONVENTION.zh-CN.md). Use a lowercase English prefix and a Chinese subject, for example `fix(desktop/tray): 修复点击托盘图标后主窗口无法恢复的问题`. Limit the full title to 50 characters, omit the final period, and leave a blank line before the Chinese body. Separate Android and desktop commits unless changes are identical.

Link relevant issues, explain behavior and compatibility changes, and report commands, results, and untested areas. Include redacted before-and-after screenshots for UI changes.
