# Auto review Plus

> **Safety notice:** A device reboot during Plugins navigation is under investigation. Its cause is not yet known. Version 0.1.4 keeps the custom settings UI isolated. The original 0.1.1 package still contains that UI.

English | [中文](README.zh.md)

A third-party DSH plugin that reviews tool calls, adapts to models that reject `temperature: 0`, and can select Auto review by default for new top-level sessions.

## Compatibility

The package requires DSH `>=0.2.2-rc.1 <0.3.0-0` and Node.js 24.9 or newer. DSH packages are external peers supplied by the host. The package has its own npm name and Cordis entry, `auto-review-plus`.

Auto uses full host access after model authorization. The reviewer can misclassify an action and consumes an additional model request per reviewed tool call. Native tools and PTC inner tool calls are reviewed; direct Node effects inside a PTC program remain outside the review path.

## Install

Auto is an exclusive permission provider. A live unload of an Auto reviewer changes its active Auto sessions to Full access. Protect active sessions during a replacement and verify their permissions afterward. A general-purpose live handoff procedure is not yet available.

Build and pack this repository:

```sh
mkdir -p build
npm pack --pack-destination build
```

When the profile has no other Auto provider, the profile launcher can install the tarball:

```sh
dsh plugin --profile web add /absolute/path/dsh-auto-review-plus-0.1.4.tgz
```

Check the DSH plugin manager result and the selected permissions after installation.

## Default for new sessions

The plugin defaults `defaultForNewSessions` to `true`. Configure its own entry to change this choice:

```yaml
- id: auto-review-plus
  config:
    defaultForNewSessions: true
```

The custom Plugins-page control remains isolated. Configure this option through the profile patch shown above. The plugin's flag selects Auto for new sessions independently of DSH's core default-permission setting.

The default applies before core permission initialization for newly created top-level sessions. Recorded setup permissions, restored sessions, seeded sessions, and subagents retain their permissions. Manual permission changes after creation remain effective. An already existing empty session is still an existing session.

## Data sent for review

Each review uses the session's selected provider and model. The request includes the working directory, retained user and project instructions, relevant tool schemas, and past and pending tool-call arguments. These fields can contain sensitive data. Check the provider's processing and retention policies before enabling Auto.

## Reasoning effort

For GPT models that advertise `medium`, the reviewer uses it when the adapter default is absent, `off`, or `none`. Codex can send `none` when the request omits effort, even for models that reject it. Other routes keep their adapter defaults. This selection applies to review requests, including temperature retries.

## Temperature recovery

A route initially receives `temperature: 0`. An explicit unsupported-parameter or default-only-value response permits one repeat of the same frozen review with the field omitted. Later reviews for the same live Session, provider, and model keep the omission. Concurrent first calls share capability discovery and retain independent authorization decisions. Recreating the Session or plugin clears the preference.

The plugin uses the adapter's structured failure code and HTTP status when available, plus narrowly recognized direct provider diagnostics. Existing authentication, rate-limit, transport, and server failure codes retain their failure behavior. Transports that discard status restrict detection to the direct diagnostic text they expose; distinct raw HTTP responses can then be indistinguishable. A failed compatibility repeat returns `AUTO_REVIEW_FAILED`.

## License and origin

MIT. The reviewer is derived from the official Auto review implementation, with attribution and scope recorded in [NOTICE](NOTICE.md).
