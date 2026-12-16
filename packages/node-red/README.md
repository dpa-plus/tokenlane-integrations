# Tokenlane for Node-RED

Use the **Tokenlane AI** node to process a message, PDF or recording. Use **Tokenlane decision** to assign a label and send low-confidence results to a separate review output. For example, mask the email address in a shift report, then suggest which team should review it.

## Install

Requires Node.js 22.9 or later and Node-RED 4 or 5. Search for **@tokenlane/node-red** in **Manage palette → Install**, or run this in the Node-RED user directory and restart Node-RED:

~~~sh
npm install @tokenlane/node-red
~~~

If the palette index has not refreshed yet, build from source with **npm pack** in **packages/node-red** and install the archive as described below.

The nodes are MIT-licensed. Model calls use your [Tokenlane business workspace](https://tokenlane.de/) and incur charges. The package has no additional runtime dependencies.

## Try a shift report

![A masked shift note is routed to a suggested queue or to manual review. Errors are handled separately.](https://raw.githubusercontent.com/dpa-plus/tokenlane-integrations/main/.github/assets/node-red-review.png)

1. Open **Import → Examples → @tokenlane/node-red → Review a shift report**. You can also [import the example JSON](https://github.com/dpa-plus/tokenlane-integrations/blob/main/packages/node-red/examples/Review%20a%20shift%20report.json) directly.
2. Open **Mask contact details**. Next to **Account**, add a configuration with a name and a dedicated [inference key](https://tokenlane.de/keys). Set a spending limit and allow the two example models, grunden/gliner-multi-pii and tokenlane/decisions. Use that same account on **Choose review team**.
3. Deploy, open **Debug** and click **Test a shift note**. Two billed calls process a synthetic message. The expected label is **maintenance**. The second output receives the suggestion if the score falls below 0.8.
4. Replace the sample with a synthetic inventory request. Keep an email address in the text to exercise the redaction guard. The example makes no changes to equipment or external systems.

## Tokenlane AI

Choose an operation. The model picker lists public models that support it. Choose **Enter model ID…** to pin another revision or enter an ID that is not listed. Discovery uses only the public catalog, without a key. The gateway enforces workspace and key permissions at request time.

| Operation | Input in msg.payload | Output in msg.payload |
| --- | --- | --- |
| Chat | Text, with an optional system instruction in the editor | Complete reply as text |
| Redact contacts | Text for the detector | Masked text |
| Read PDF | PDF Buffer from a File In node | Markdown with a blank line between pages |
| Transcribe audio | Audio Buffer matching the selected format | Transcript |
| Embed text | One text | Numeric vector |
| Rerank documents | Object with a query string and a documents array of strings | Ranked entries with index, text and score |

File inputs are limited to 25 MiB. For audio, choose WAV, MP3, M4A, FLAC, OGG or WebM. Select a model that supports the recording format. When searching documents, use the same embedding model for indexing and queries.

## Tokenlane decision

Write a question, define two or more distinct categories, then choose a threshold between 0 and 1. Category IDs start with a letter and use letters, numbers and underscores.

- **Output 1** receives decisions at or above the threshold.
- **Output 2** receives lower scores for manual review.
- Both carry the chosen ID in **msg.payload** and the score in **msg.tokenlane.confidence**. Use **msg.tokenlane.needsReview** to retain the routing decision downstream.

Add a Switch node after output 1 to separate categories. Use a catch-all category and send it to a reviewer. Confidence is an estimate. A high score is not approval to take a safety-critical action.

## Data handling and errors

Both nodes replace **msg.payload** and **msg.tokenlane**. Other message fields, including **msg.topic**, pass through. The metadata includes the selected model, available usage data, and the number of matches or pages where relevant.

Only the operation input and configured parameters go to the gateway. The redaction detector sees the original text. By default the redaction node stops when it finds nothing, the text is unchanged or an @ sign remains. These checks cannot guarantee complete masking. Other message properties, Debug nodes and Catch nodes may contain original data. Keep credentials in the account configuration, set a persistent credential secret on the runtime and review logging before processing sensitive data.

Under **Routing and data policies**, choose a preference for price, latency or throughput, disable provider fallbacks, require zero provider retention or exclude training. Set mandatory [data policies](https://tokenlane.de/docs/guides/privacy-and-compliance) on your key or workspace. If no eligible route remains, the call may fail.

Connect a **Catch** node for errors. Invalid input, incomplete responses and timeouts do not go to either normal output. A 401 indicates a credential problem. For 402 check balance and limits. For 403 or 404 check the model, key permissions and available routes. This module does not retry failed calls.

### When a model is listed but a call fails

- **Chat aliases** — If an API key uses an allowlist, check the selected model's `canonical_slug` in the [public catalog](https://api.tokenlane.de/v1/models). An alias by itself may not grant access to the underlying model. Ask the workspace owner to approve the exact revision or choose an already permitted model.
- **Transcription budgets** — If the automatic pool cannot reserve enough credit, try an allowed fixed model with per-second pricing, such as `openai/whisper-large-v3-turbo`. Check the recording length and price before retrying.

## Development

Run **npm test** for the offline tests. To test the packaged files, use **npm pack**, install the resulting archive in a clean Node-RED user directory and restart. To remove the package, remove the nodes and unused account configuration from your flows, deploy, uninstall the package in the palette manager and revoke any dedicated key.
