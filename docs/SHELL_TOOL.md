# The shell tool (`bash` / `run_shell`)

DevSpace can expose one shell tool so an MCP client can run build, test, git and
inspection commands inside an open workspace.

It is **disabled by default**. Enabling it grants arbitrary local command
execution as the account running DevSpace, so it must be a deliberate operator
decision.

## Enable / disable

`~/.devspace/config.json`:

```json
{
  "shell": {
    "enabled": true,
    "envPassThrough": []
  }
}
```

Restart the agent after changing it:

```sh
launchctl bootout gui/$(id -u)/com.liz.devspace
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.liz.devspace.plist
```

Environment-variable equivalents: `DEVSPACE_SHELL_ENABLED=true|false`,
`DEVSPACE_SHELL_ENV_PASSTHROUGH=NAME1,NAME2`.

The tool name depends on `toolNaming`: `bash` in `short` mode, `run_shell`
otherwise. Confirm with `tools/list` or `devspace_info`.

## How to call it

```json
{
  "workspaceId": "ws_...",
  "command": "npm test",
  "workingDirectory": "packages/web",
  "timeout": 120
}
```

- `workspaceId` — from `open_workspace` (required).
- `workingDirectory` — relative to the workspace root; defaults to the root.
- `timeout` — seconds, default 30, maximum 300. On timeout the command **and its
  whole process group** are killed.

## Behaviour you can rely on

| Area | Behaviour |
|---|---|
| Environment | Starts from a small allowlist: `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR`, `TERM`, `TZ`, and proxy variables (`HTTP(S)_PROXY`, `ALL_PROXY`, `NO_PROXY`). |
| Secrets | Credential-looking names (`*TOKEN*`, `*SECRET*`, `*KEY*`, `*PASSWORD*`, …) are dropped, as is `SSH_AUTH_SOCK`. `env` inside a tool call will not print this machine's API keys or OAuth tokens. |
| Opt-in | Add a name to `shell.envPassThrough` when a build genuinely needs one variable. Listed names win over the secret filter. |
| Output | Up to 64 KiB kept inline (head + tail). Larger output is truncated with a marker and the **full log path** is included. |
| Exit code | Non-zero exits are reported in the output as `[exit code N]`; the call itself is not marked as an error. |
| Timeout | The call is marked `isError` and the text says the process group was killed. |

## What it is not

The shell is **not** a sandbox. The filesystem allowlist is enforced by the
other tools; a command can still read anything the OS user can read. Do not
enable the shell on a machine whose account is more privileged than the work you
want an agent to do.

For long builds prefer the typed job tools (`start_job` / `start_capture`),
which record artifacts, logs and cancellation state.
