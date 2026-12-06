# agents.toml Configuration Schema

## Top-Level Structure

```toml
version = 1                     # Required, must be 1
agents = ["claude", "cursor", "copilot"] # Optional, agent targets
defaultRepositorySource = "github" # Optional, github or gitlab
minimum_release_age = 60        # Optional, minutes
minimum_release_age_exclude = ["getsentry/*"] # Optional

[project]                       # Optional
[trust]                         # Optional
[[skills]]                      # Optional, array of skill entries
[[mcp]]                         # Optional, array of MCP servers
[[hooks]]                       # Optional, array of hook declarations
[[subagents]]                   # Optional, array of subagent dependencies
[[plugins]]                     # Optional, array of plugin dependencies
```

## Top-Level Fields

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `version` | integer | Yes | -- | Schema version, must be `1` |
| `defaultRepositorySource` | string | No | `github` | Host for shorthand `owner/repo` sources. Valid values: `github`, `gitlab` |
| `agents` | string[] | No | `[]` | Agent targets: `claude`, `cursor`, `codex`, `copilot`, `vscode`, `grok`, `opencode`, `pi`, `antigravity`, `augment` |
| `minimum_release_age` | integer | No | -- | Minimum commit age, in minutes, before a git skill, subagent, or plugin can install |
| `minimum_release_age_exclude` | string[] | No | `[]` | Sources that bypass `minimum_release_age` |

## Project Section

```toml
[project]
name = "my-project"             # Optional, display name
```

## Symlinks Section

```toml
[symlinks]
targets = [".claude", ".cursor"]  # Legacy: explicit symlink targets
```

When `agents` is set, symlink targets are derived automatically. The `[symlinks]` section is for backward compatibility.

## Skills Section

### Regular Skills

```toml
[[skills]]
name = "find-bugs"              # Required, unique skill identifier
source = "getsentry/skills"     # Required, skill source
ref = "v1.0.0"                  # Optional, pin to tag/branch/commit
path = "tools/my-skill"         # Optional, subdirectory within repo
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Unique identifier. Pattern: `^[a-zA-Z0-9][a-zA-Z0-9._-]*$` |
| `source` | string | Yes | `owner/repo`, `owner/repo@ref`, GitHub/GitLab URL, `https://<domain>`, `git:url`, or `path:relative` |
| `ref` | string | No | Tag, branch, or commit SHA to pin |
| `path` | string | No | Subdirectory containing the skill within the source repo |

### Wildcard Skills

```toml
[[skills]]
name = "*"                      # Wildcard: install all skills from source
source = "getsentry/skills"     # Required
ref = "v1.0.0"                  # Optional
path = "skills/engineering"     # Optional, recursive discovery scope
exclude = ["deprecated-skill"]  # Optional, skills to skip
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | literal `"*"` | Yes | Wildcard marker |
| `source` | string | Yes | Same formats as regular skills |
| `ref` | string | No | Tag, branch, or commit SHA to pin |
| `path` | string | No | Source subdirectory to discover recursively; `.` means the source root |
| `exclude` | string[] | No | Skill names to skip. Default: `[]` |

## Trust Section

```toml
[trust]
allow_all = true                    # Allow any source

# OR restrict to specific sources:
[trust]
github_orgs = ["getsentry"]         # GitHub org names
github_repos = ["ext-org/repo"]     # Exact owner/repo pairs
git_domains = ["git.corp.example.com"]  # Git URL domains
```

| Field | Type | Description |
|-------|------|-------------|
| `allow_all` | boolean | Allow all sources (overrides other fields) |
| `github_orgs` | string[] | Allowed GitHub organizations |
| `github_repos` | string[] | Allowed exact `owner/repo` pairs |
| `git_domains` | string[] | Allowed domains or domain path prefixes for `git:` URLs (e.g., `gitlab.com/myorg`) |

No `[trust]` section = allow all sources (backward compatible).

## MCP Section

### Stdio Transport

```toml
[[mcp]]
name = "github"                     # Required, unique server name
command = "npx"                     # Required for stdio
args = ["-y", "@modelcontextprotocol/server-github"]  # Optional
env = ["GITHUB_TOKEN"]             # Optional, env vars to pass through
```

### Streamable HTTP Transport

```toml
[[mcp]]
name = "remote-api"                 # Required, unique server name
url = "https://mcp.example.com/mcp" # Required for Streamable HTTP
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Unique server identifier |
| `command` | string | Stdio only | Command to execute |
| `args` | string[] | No | Command arguments |
| `env` | string[] | No | Environment variable names to pass through |
| `url` | string | Streamable HTTP only | Server URL |
| `headers` | table | No | HTTP headers |

## Hooks Section

```toml
[[hooks]]
event = "PreToolUse"                # Required
matcher = "Bash"                    # Optional, tool name filter
command = "my-lint-check"           # Required
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `event` | string | Yes | `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop` |
| `matcher` | string | No | Tool name to match (omit for all tools) |
| `command` | string | Yes | Shell command to execute |

## Subagents Section

```toml
[[subagents]]
name = "code-reviewer"          # Required, unique subagent identifier
source = "getsentry/agent-pack" # Required, source repository or path
ref = "v1.0.0"                  # Optional, pin to tag/branch/commit
path = "agents/code-reviewer.md" # Optional, artifact path within source
targets = ["claude", "codex"]   # Optional, subset of configured agents
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Unique subagent identifier |
| `source` | string | Yes | `owner/repo`, `owner/repo@ref`, GitHub/GitLab URL, `git:url`, or `path:relative` |
| `ref` | string | No | Tag, branch, or commit SHA to pin |
| `path` | string | No | Subagent artifact path within the source repo |
| `targets` | string[] | No | Runtime targets for generated subagent files |

## Plugins Section

```toml
[[plugins]]
name = "review-tools"           # Required, unique plugin identifier
source = "getsentry/agent-plugins" # Required, source repository or path
ref = "v1.0.0"                  # Optional, pin to tag/branch/commit
path = "plugins/review-tools"   # Optional, plugin directory within source
targets = ["claude", "cursor", "codex", "copilot", "grok", "opencode", "pi"]
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Unique plugin identifier |
| `source` | string | Yes | `owner/repo`, `owner/repo@ref`, GitHub/GitLab URL, `git:url`, or `path:relative`; well-known HTTPS sources are not supported for plugins |
| `ref` | string | No | Tag, branch, or commit SHA to pin |
| `path` | string | No | Plugin directory path within the source repo |
| `targets` | string[] | No | Plugin runtime targets; defaults to configured `agents` |

## Lockfile (agents.lock)

Auto-generated. Do not edit manually. In project scope, it is gitignored automatically; global scope does not modify repository Git files.

```toml
version = 1

[skills.find-bugs]
source = "getsentry/skills@v1.0.0"
resolved_url = "https://github.com/getsentry/skills.git"
resolved_path = "plugins/sentry-skills/skills/find-bugs"
resolved_ref = "v1.0.0"
resolved_commit = "0123456789abcdef0123456789abcdef01234567"

[subagents.code-reviewer]
source = "getsentry/agent-pack"
resolved_url = "https://github.com/getsentry/agent-pack.git"
resolved_path = "agents/code-reviewer.md"
resolved_commit = "0123456789abcdef0123456789abcdef01234567"

[plugins.review-tools]
source = "getsentry/agent-plugins"
resolved_url = "https://github.com/getsentry/agent-plugins.git"
resolved_path = "plugins/review-tools"
resolved_commit = "0123456789abcdef0123456789abcdef01234567"
```

| Field | Type | Description |
|-------|------|-------------|
| `source` | string | Original source from `agents.toml` |
| `resolved_url` | string | Resolved git URL or well-known HTTP base URL |
| `resolved_path` | string | Subdirectory within repo |
| `resolved_ref` | string | Ref that was resolved (omitted for default branch) |
| `resolved_commit` | string | Full commit SHA that was installed. Informational only |

Local path skills, subagents, and plugins have `source` only.

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `DOTAGENTS_STATE_DIR` | Override cache location (default: `~/.local/dotagents`) |
| `DOTAGENTS_HOME` | Override global-scope location (default: `~/.agents`) |
| `COPILOT_HOME` | Override Copilot global skills and MCP location with a non-empty absolute path (default when unset: `~/.copilot`) |
