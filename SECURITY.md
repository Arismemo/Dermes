# Security policy

## Supported versions

Dermes is a desktop client, so a security fix is shipped as a new release rather than patched into existing builds.

| Version | Supported |
| --- | --- |
| [Latest release](https://github.com/Arismemo/Dermes/releases/latest) | Yes |
| older releases | No |

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub's private vulnerability reporting instead: open the Security tab of this repository and choose "Report a vulnerability", or go to `https://github.com/Arismemo/Dermes/security/advisories/new`. A report is visible to the maintainers only.

This channel is for security problems only. A report about how someone behaves in the community follows the [Code of Conduct](CODE_OF_CONDUCT.md#reporting-an-issue).

If a fix is needed, it is released as a new version, and the changelog credits the reporter unless they prefer to stay unnamed.

## What to report

Reports that matter to Dermes include:

- A way to read the API key from `~/.config/dermes/config.toml`, or to reach the key from the web view, without access to the user's account.
- Command execution through the arguments Dermes passes to `ssh`, `open`, or the system text editor.
- Crashes or hangs caused by a malicious or compromised API server, for example malformed events or oversized payloads.
- Anything else that lets another party run code or read data on the Mac that runs Dermes.

Problems in Hermes Agent itself belong with the upstream project. So do issues that already require access to the user's own account, which can read the config file directly.

## How Dermes handles secrets

- By default the API key is stored in plain text in `~/.config/dermes/config.toml`. A node can keep its keys in the macOS login Keychain instead (service `xyz.dermes.desktop`); the file then holds none, and Dermes reads the Keychain through Security.framework, never through a command line. Dermes creates the file with `0600` permissions, sends the key only to the `base_url` of its own profile, and never passes it to the web view; the frontend receives profiles without keys.
- A profile's `base_url` decides where its key is sent. Use `localhost` or an SSH tunnel for remote servers. A plain `http://` URL to another machine sends the key unencrypted.
- Dermes contacts GitHub only when you check for updates or switch on the check every 7 days. The request goes to `api.github.com` and carries no identifier.
- `dermes://` and `hermes://` links can come from any web page. They only open the settings, add text to a draft, or prefill a skill installation. Sending and installing always need your action.
- The web view runs under a strict content security policy: scripts only from the app, and no remote images or connections.
- Conversation history, including pasted images, is kept in the app's WebKit storage under `~/Library/WebKit/`. It is not encrypted separately from the user account, so anyone who can read the home directory can read it.
- `ssh_tunnel` is split into arguments for `ssh` without a shell. Dermes finds `ssh` through `PATH` (with `/opt/homebrew/bin` and `/usr/local/bin` added in front) and prepends `BatchMode=yes` and keep-alive options. Whoever can edit `config.toml` can start `ssh` with arbitrary arguments, which includes running local commands through options such as `ProxyCommand`. Treat write access to that file as the ability to run commands as your user.

## Release integrity

Release builds are ad-hoc signed and not notarized. There is no Developer ID certificate behind the signature: `codesign --verify` shows that a bundle is complete and unchanged since it was built, but it cannot tell who built it. Because the builds are not notarized, macOS asks for confirmation the first time the app opens (see the README).

Each release ships a `SHA256SUMS.txt` produced in the same workflow run as the files it lists. It confirms that a download is intact; the authenticity of a release rests on it coming from the Releases page of this repository.
