# Auto review Plus

A device reboot during Plugins navigation is under investigation. The cause is not yet known. Version 0.1.4 keeps the custom settings UI isolated.

Review tool calls with the current agent's provider and model. A permitted action executes with Full access; a denied action follows the Session's approval policy.

- `defaultForNewSessions: true` selects Auto for newly created top-level sessions.
- Temperature starts at zero and is omitted after an explicit incompatibility response, with one immediate retry and Session/provider/model-local memory.
- GPT reviews use `medium` when the model supports it and the adapter has no active default effort.
- Restored and inherited permissions remain effective.

Review requests include the working directory, retained instructions, tool schemas, and tool-call arguments. These may contain sensitive data. The selected provider's processing and retention policies apply.

Auto review is experimental and can misclassify actions. Each reviewed call consumes an additional model request; compatibility recovery can add one more. Native tools and PTC inner tool calls are reviewed. Direct Node effects inside a PTC program remain outside the review path. Enable one Auto reviewer at a time. Live removal can change active Auto sessions to Full access.
