<a href="https://tokenlane.de/"><img src=".github/assets/integrations.svg" alt="Tokenlane integrations for team chat and workflow automation" width="100%" /></a>

# Tokenlane integrations

Use [Tokenlane](https://tokenlane.de/) in a team chat or an automation flow. Each integration is independent. Install only the one you need.

| Integration | Install | A good first task |
| --- | --- | --- |
| [Open WebUI](packages/open-webui/) | [Open WebUI Function](https://github.com/dpa-plus/tokenlane-integrations/releases/tag/open-webui-v0.1.0) | Offer a short model list with routing and privacy controls |
| [Node-RED](packages/node-red/) | [Node-RED Flow Library](https://flows.nodered.org/node/@tokenlane/node-red) | Route a maintenance note to a team or a human reviewer |

## Before you connect

Create a dedicated [inference key](https://tokenlane.de/keys) with a spending limit for each installation. The software is free. Model calls use your business workspace's balance. Neither integration needs a management key.

Set the required [data policies](https://tokenlane.de/docs/guides/privacy-and-compliance) on your key or workspace before sending real data. A model appearing in a menu does not grant access. Requests can fail if no route meets all your rules.

[n8n](https://tokenlane.de/docs/guides/n8n) · [Hermes Agent](https://tokenlane.de/docs/guides/hermes-agent) · [Examples](https://github.com/dpa-plus/tokenlane-examples) · [Report an issue](https://github.com/dpa-plus/tokenlane-integrations/issues)
