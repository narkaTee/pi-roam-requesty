# Requesty

A native Pi Roam model-provider plugin for Requesty. It defaults to the EU router and discovers the models available to the signed-in account. This is not a Pi CLI extension.

## Status

Tests cover catalog discovery, facet builds, credential replacement with Auth and Secrets stand-ins, and mocked chat and classifier requests. Live tests on this Pi Roam also exercised both chat APIs and all five decision models available to the test account. Editable per-provider or per-model API and endpoint overrides are not yet available.

## Install and set up

1. On the Pi Roam server machine, install dependencies in this folder with `npm install --ignore-scripts`.
2. Install the folder as a plugin source using `pi-roam plugin install /absolute/path/to/this/folder`, or add that folder in the Plugins page. Enable `narka.requesty` and its required Pi Roam plugins if prompted. Apply changes or restart if Pi Roam requests it.
3. Create a **Requesty** provider in the desired place, and enter your Requesty API key in the secret sign-in form. Do not put the key in a file, shell command, or repository. A user with permission to manage the provider can use **Sign in again** to replace it.
4. The provider discovers models while held. Use its settings page to see models and refresh manually. Give the relevant session access to the provider and select a discovered model using Pi Roam's normal model selection.

Pi Roam stores the credential in its Secrets vault; this plugin persists only its opaque vault token, model metadata, refresh time and prompt-cache preference. Requests send the key to the configured Requesty EU router. As with any model provider, users with permission to use it can make requests charged to the account.

## Discovery and routing

Discovery uses the account’s key to request `GET /v1/models/chat`, `GET /v1/models/decision`, and `GET /v1/models/image` from `https://router.eu.requesty.ai`. Each successful list is persisted per provider and automatically refreshed after 24 hours while the provider is held. Manual refresh forces network requests. On a partial failure, successful catalogs still update and failed catalogs keep their previous lists. Automatic failures are retried after 15 minutes; a failed manual refresh is shown in settings. Changing credentials clears all three catalogs; an in-flight refresh cannot replace them with the old account’s lists.

As in the [reference extension](https://github.com/narkaTee/agent-magic/tree/main/pi-extensions/requesty-provider), the default wire API is `anthropic-messages` at `https://router.eu.requesty.ai`. IDs starting with `mistral/`, `nebius/`, `bedrock/kimi-`, or `bedrock/minimax-` use `openai-completions` at `https://router.eu.requesty.ai/v1`. The reference's incompatible Azure and Nebius IDs are excluded. Model IDs otherwise retain their routing prefixes and suffixes.

The standalone discovery module also has an in-memory cache and optional base URL argument, but these are not exposed as provider settings; they do not provide an endpoint override in the Pi Roam UI. The provider uses its own persisted timestamp and list for 24-hour freshness. Managed-model discovery is not enabled by default.

## Decision models

Refresh the Requesty provider to discover the decision models approved for its API key via `GET /v1/models/decision`. Use Pi Roam's **Model tools** to list and call them as classifiers, not as chat models. Their Pi Roam model IDs begin with `decision:`; chat IDs are unchanged for models that support both. Known decision-only routes are excluded from the chat picker.

The classifier sends yes/no, choice, and score questions to Requesty's non-streaming EU `POST /v1/decisions` endpoint. It uses the same vault-backed credential as chat.

## Image models

Pi Roam’s **Image** tools list the account-approved models from `/v1/models/image` with IDs prefixed by `image:`. The plugin sends text-to-image requests to `POST /v1/images/generations` on the EU router. The image catalog does not advertise per-model editing, sizing, or format support, so the plugin does not offer editing. Chat models that can read images are a separate capability.

## Development

```sh
npm install --ignore-scripts
npm test
npm run typecheck
npm run check:plugin
```

No actual Requesty credentials are needed for the tests. Never add keys, `.env` files or credential-bearing logs to this repository.
