# Configuration (agents.toml)

## Top Level

```toml
version = 1
agents = ["claude", "cursor"]

[[skills]]
name = "find-bugs"
source = "getsentry/skills"
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `version` | integer | required | Must be `1` |
| `agents` | string[] | `[]` | Agent targets, see [Agents](#agents) |
| `defaultRepositorySource` | string | `github` | Host for `owner/repo` shorthand: `github` or `gitlab` |
| `minimum_release_age` | integer | none | Minutes a git commit must age before install. Local and well-known sources are not affected |
| `minimum_release_age_exclude` | string[] | `[]` | Sources that skip the age gate, e.g. `["getsentry/*"]` |

`[project] name` is an optional display name. `[symlinks] targets` is legacy; targets now come from `agents`.

## Skills

```toml
[[skills]]
name = "find-bugs"
source = "getsentry/skills"
ref = "v1.0.0"
path = "plugins/sentry-skills/skills/find-bugs"
```

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Matches `^[a-zA-Z0-9][a-zA-Z0-9._-]*$` |
| `source` | Yes | See source formats below |
| `ref` | No | Tag, branch, or commit to pin |
| `path` | No | Skill directory within the source |

| Source format | Example |
|---------------|---------|
| GitHub shorthand | `getsentry/skills` |
| GitHub pinned | `getsentry/skills@v1.0.0` |
| GitHub or GitLab HTTPS | `https://github.com/owner/repo` |
| GitHub SSH | `git@github.com:owner/repo.git` |
| Any other git remote | `git:https://git.corp.dev/team/skills` |
| Well-known HTTPS | `https://cli.sentry.dev` (uses `.well-known/skills/`) |
| Local | `path:./my-skills/custom` (relative to the scope root) |

### Wildcard Skills

```toml
[[skills]]
name = "*"
source = "getsentry/skills"
path = "skills/engineering"
exclude = ["deprecated-skill"]
```

`install` finds every skill under `path` and installs each one not in `exclude`. `path = "."` means the source root. The path cannot leave the source. Well-known sources do not support `path` here. Each skill gets its own lockfile entry. `add <source> --all` writes this entry.

## Trust

Without a `[trust]` section, all sources are allowed.

```toml
[trust]
github_orgs = ["getsentry"]
github_repos = ["external-org/specific-repo"]
git_domains = ["git.corp.example.com", "gitlab.com/myorg"]
```

| Field | Matches |
|-------|---------|
| `allow_all` | Any source. Overrides the other fields |
| `github_orgs` | GitHub sources by owner |
| `github_repos` | Exact `owner/repo` |
| `git_domains` | `git:` URLs by domain or domain path prefix |

A source passes if it matches any rule. `path:` sources are always allowed. `add` and `install` check trust before any network call.

## MCP Servers

```toml
[[mcp]]
name = "github"
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env = ["GITHUB_TOKEN"]

[[mcp]]
name = "remote-api"
url = "https://mcp.example.com/mcp"
headers = { Authorization = "Bearer token" }
```

Stdio servers need `command` (optional `args`, and `env` names to pass through). Streamable HTTP servers need `url` (optional `headers`).

Project config files per agent:
- Claude: `.mcp.json`
- Cursor: `.cursor/mcp.json`
- Codex: `.codex/config.toml` (shared with other Codex config)
- VS Code: `.vscode/mcp.json`
- OpenCode: `.opencode/opencode.jsonc`, or an existing OpenCode config file
- GitHub Copilot: `.mcp.json` or an existing `.github/mcp.json`. Global: `$COPILOT_HOME/mcp-config.json`
- Pi: `.pi/mcp.json`
- Antigravity: `.agents/mcp_config.json`. Global: `~/.gemini/config/mcp_config.json`. URLs and headers must be literal. `env` names are not written; servers inherit Antigravity's environment
- Augment: `.augment/settings.json` (shared with other Augment settings)

## Hooks

```toml
[[hooks]]
event = "PreToolUse"
matcher = "Bash"
command = "my-lint-check"
```

`event` is `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, or `Stop`. `matcher` is an optional tool name; omit it for all tools.

Hook files per agent:
- Claude and VS Code: `.claude/settings.json`
- Cursor: `.cursor/hooks.json`. `PreToolUse` becomes `beforeShellExecution` and `beforeMCPExecution`, `PostToolUse` becomes `afterFileEdit`, `UserPromptSubmit` becomes `beforeSubmitPrompt`, `Stop` becomes `stop`
- Augment: `.augment/settings.json`. `UserPromptSubmit` is written as `PromptSubmit`
- Codex, OpenCode, Copilot, Pi, Antigravity: not supported; install and sync warn

## Subagents

```toml
[[subagents]]
name = "code-reviewer"
source = "getsentry/agent-pack"
path = "agents/code-reviewer.md"
targets = ["claude", "codex", "opencode"]
```

Fields match skills (`name`, `source`, `ref`, `path`), plus `targets`, a subset of `agents`. Canonical files go in the scope's managed agents directory. dotagents writes runtime files for supported agents.

## Plugins

```toml
[[plugins]]
name = "review-tools"
source = "getsentry/agent-plugins"
path = "plugins/review-tools"
targets = ["claude", "cursor", "codex", "copilot", "grok", "opencode", "pi"]
```

Fields match subagents. `targets` defaults to `agents`. Well-known HTTPS sources are not supported. Bundles go in `.agents/plugins/` or `~/.agents/plugins/`, and dotagents writes runtime outputs for each target.

## Agents

Valid `agents`: `claude`, `cursor`, `codex`, `vscode`, `opencode`, `copilot`, `pi`, `antigravity`, `augment`. `grok` is also accepted, for plugin output only.

- Claude and Cursor get a `.claude/skills/` symlink to the managed skills directory
- Codex, VS Code, OpenCode, Copilot, Pi, Antigravity, and Augment read `.agents/skills/` natively. Global Copilot skills follow `$COPILOT_HOME/skills/`; global Antigravity skills use `~/.gemini/config/skills/`
- Antigravity and Augment are opt-in: a fresh global `agents.toml` leaves them out

## Scopes

Global (default) uses `DOTAGENTS_HOME` or `~/.agents/`. `--global` is the explicit spelling; `--user` is an alias.

Project (`--project`) uses the Git repository root, or the current directory outside Git. `--project init` creates `agents.toml`; other project commands require it and never fall back to global. Never combine `--project` with `--global` or `--user`. Switching scope never copies or merges config.

At global scope `~/.claude/skills/` (Claude and Cursor) is a real directory with one link per skill in `~/.agents/skills/`, so Claude Code's own folders (`synced/`, `.trash/`, `.staging/`) stay out of the shared directory. `sync` moves a skill created directly in `~/.claude/skills/` into `~/.agents/skills/` and declares it. OpenCode reads `~/.claude/skills/` itself; set `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1` to keep claude.ai skills out of it.

## Lockfile (agents.lock)

Generated. Do not edit.

```toml
version = 1

[skills.find-bugs]
source = "getsentry/skills@v1.0.0"
resolved_url = "https://github.com/getsentry/skills.git"
resolved_path = "plugins/sentry-skills/skills/find-bugs"
resolved_ref = "v1.0.0"
resolved_commit = "0123456789abcdef0123456789abcdef01234567"
```

`[subagents.<name>]` and `[plugins.<name>]` use the same fields. `resolved_ref` is omitted for the default branch. `resolved_commit` is informational. Local sources record `source` only.

## Project Gitignore

`init` adds `agents.lock` and `.agents/.gitignore` to the root `.gitignore`. `.agents/.gitignore` lists managed skills, subagents, and plugins. In-place sources (`path:.agents/skills/...`) stay tracked. If the entries are missing, `install` and `sync` warn; `--project doctor --fix` adds them. Global scope never touches repository gitignore files.

## Caching and Environment

| Variable | Purpose |
|----------|---------|
| `DOTAGENTS_STATE_DIR` | Cache location (default `~/.local/dotagents`) |
| `DOTAGENTS_HOME` | Global scope location (default `~/.agents`) |
| `COPILOT_HOME` | Copilot global skills and MCP location, an absolute path (default `~/.copilot`) |

Git sources are shallow clones, fetched on every install. Well-known sources refresh after 24 hours.

## Troubleshooting

- Skills not installing: check syntax with `--project list`, clone the source by hand, check `[trust]`, run `--project doctor`
- Broken symlinks: `--project sync`
- Gitignore, legacy fields, or managed hooks: `--project doctor --fix`
