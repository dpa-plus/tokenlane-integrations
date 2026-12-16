# Tokenlane for Open WebUI

Give your team a model picker with a short list of approved choices, or discover the public chat catalog. Use an individual inference key per person or a single workspace key. The Pipe also lets an administrator set routing preferences and request data safeguards without writing custom request bodies.

**Already using an OpenAI-compatible connection?** For ordinary chat, point it at [the Tokenlane API](https://tokenlane.de/docs/guides/quickstart). Use this Pipe when you need the extra controls below.

## Install

Tested with Open WebUI 0.14.0. Requires an administrator and a [Tokenlane business workspace](https://tokenlane.de/). The Pipe is free under the MIT license. Inference and optional contact detection are billed by Tokenlane.

1. Review the [complete Python file](./tokenlane.py). Open WebUI Functions run Python code on your server. This file uses libraries bundled with Open WebUI.
2. In **Settings → Functions**, create a Function named **Tokenlane** with ID `tokenlane`. Paste the file, save and enable the Function. Limit access to the intended users. You do not need to enable it globally.
3. Before entering keys, enable [Valve encryption](https://docs.openwebui.com/reference/plugins/arguments-and-valves/#encrypting-valve-values-at-rest) and retain a stable WEBUI_SECRET_KEY. Password fields mask values on screen but do not encrypt storage.
4. In **Valves**, select a key mode below. Use an [inference key](https://tokenlane.de/keys) with a spending limit. Never paste a key into the Python file, a chat or a support issue.
5. Refresh the model list and select **Tokenlane · tokenlane/allround**. Start with a synthetic request such as “Summarize this note in one sentence: the workshop closes at five.”

| KEY_MODE | Who supplies the key | What happens when it is missing |
| --- | --- | --- |
| shared | An administrator sets API_KEY under Valves. All users of this Pipe share its permissions and spending limit. | The request stops. |
| individual | Each person sets API_KEY under their own User Valves. Clear the shared key before switching. | The request stops without using a shared key. |

## Model selection and routing

| Setting | Effect |
| --- | --- |
| MODELS | Comma-separated IDs. The default choices are the Allround pool and DeepSeek V4.1 Flash. Use an exact model ID to pin a revision. Enter * alone for public chat models, cached for five minutes. |
| SORT | auto uses the gateway default. price prefers low cost, latency prioritizes first response time, and throughput prioritizes output speed. |
| DISABLE_FALLBACKS | Do not try another provider if the first route fails. |
| REQUIRE_ZDR | Request zero retention by the inference provider. |
| DENY_TRAINING | Exclude providers that use request data for training. |
| MASK_CONTACTS | Request masking of detected emails and phone numbers in text chats. Matches remain placeholders in the answer. |

The same model menu is visible to everyone with access to this Pipe. Discovery uses the public catalog without credentials. A model may still be unavailable to a given key. Set mandatory restrictions, including jurisdiction, on your [Tokenlane key or workspace](https://tokenlane.de/docs/guides/privacy-and-compliance). The menu is not an access policy.

## Data flow

The Pipe sends messages and selected chat parameters to **https://api.tokenlane.de/v1/chat/completions**. Messages can include retrieved knowledge, tool definitions and results. The Pipe does not add your Open WebUI profile, session IDs or arbitrary metadata to the request. Tokenlane routes the request to eligible inference providers. Open WebUI history, files and external tools have their own storage and privacy settings.

**Contact masking is optional.** The detector sees the original text. Detection may miss data. An optional gateway policy can permit unmasked processing if a detector fails. For mandatory protection, require redaction on the key. Turn off tools and structured output, use text only and review [redaction limits](https://tokenlane.de/docs/guides/pii-redaction). This Pipe never retries a failed request without masking.

## Troubleshooting

- **No model appears** — Check that the Function is enabled and accessible to the user. If public discovery fails, set explicit model IDs in MODELS and refresh the list.
- **401 or 402** — Verify the key mode, key, workspace balance and spending limits.
- **403 or 404** — Check the model, allowed providers and routing requirements. For aliases, compare the [catalog](https://api.tokenlane.de/v1/models) field `canonical_slug` with the key's allowlist. The underlying revision may require explicit permission. Choose an allowed model or ask your administrator.
- **Remove** — Choose another model, disable and delete the Function, refresh the model list, and revoke any key dedicated to this installation.

## Local checks

With Python 3.12 in a clean virtual environment, run these commands from this directory. The automated tests intercept HTTP requests and need no key.

```sh
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests
```
