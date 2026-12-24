# Requesty

A native Pi Roam model-provider plugin for Requesty. It defaults to the EU router and discovers the models available to the signed-in account. This is not a Pi CLI extension.

## Status

Tests cover catalog discovery, facet builds, credential replacement with Auth and Secrets stand-ins, and mocked chat and classifier requests. Live tests on this Pi Roam also exercised both chat APIs and all five decision models available to the test account. Editable per-provider or per-model API and endpoint overrides are not yet available.

## Install and set up

On the machine running Pi Roam, install the plugin from GitHub:

```sh
pi-roam plugin install https://github.com/narkaTee/pi-roam-requesty
```

Create a **Requesty** provider in the desired place and enter your Requesty API key in the secret sign-in form. A user with permission to manage the provider can use **Sign in again** to replace it.

The provider discovers models automatically. Use its settings page to see models and refresh manually.

The GitHub source is not pinned in the install command. Review the source and updates before installing them. A separately configured compatible Requesty endpoint remains independent of this plugin.

Pi Roam stores the credential in its Secrets vault; this plugin persists only its opaque vault token, model metadata, refresh time and prompt-cache preference. Requests send the key to the configured Requesty EU router. As with any model provider, users with permission to use it can make requests charged to the account.

## Discovery and routing

Discovery uses the account’s key to request `GET /v1/models/chat`, `GET /v1/models/decision`, and `GET /v1/models/image` from `https://router.eu.requesty.ai`. Each successful list is persisted per provider and automatically refreshed after 24 hours while the provider is held. Manual refresh forces network requests. On a partial failure, successful catalogs still update and failed catalogs keep their previous lists. Automatic failures are retried after 15 minutes; a failed manual refresh is shown in settings. Changing credentials clears all three catalogs; an in-flight refresh cannot replace them with the old account’s lists.

Discovery fetches the three account catalogs directly. The provider uses the persisted lists and timestamps for freshness and does not query the managed-model endpoint.

## Decision models

Refresh the Requesty provider to discover the decision models approved for its API key via `GET /v1/models/decision`. Use Pi Roam's **Model tools** to list and call them as classifiers, not as chat models. Their Pi Roam model IDs begin with `decision:`; chat IDs are unchanged for models that support both. Known decision-only routes are excluded from the chat picker.

The classifier sends yes/no, choice, and score questions to Requesty's non-streaming EU `POST /v1/decisions` endpoint. It uses the same vault-backed credential as chat.

## Image models

Pi Roam’s **Image** tools list the account-approved models from `/v1/models/image` with IDs prefixed by `image:`. The plugin sends text-to-image requests to `POST /v1/images/generations` on the EU router. The image catalog does not advertise per-model editing, sizing, or format support, so the plugin does not offer editing. Chat models that can read images are a separate capability.

## Development

For local development, run `npm install --ignore-scripts` in a checkout, then install it with `pi-roam plugin install /absolute/path/to/this/folder` or add it in the Plugins page

```sh
npm install --ignore-scripts
npm test
npm run typecheck
npm run check:plugin
```

No actual Requesty credentials are needed for the tests.
