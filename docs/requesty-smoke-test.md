# Requesty live model smoke test

One short text-streaming prompt per discovered model ID, including regional variants, with tools disabled and thinking off. 120 returned `RQ_OK` on the first pass; TensorX Kimi answered `4` on a second, plain arithmetic prompt. This tests basic text generation, not tool calls, images, structured output, or long-context behavior.

| Model | Configured API | Result |
|---|---|---|
| `azure/decision-1@francecentral` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"response_format of type \"questions\" is required, pass the questions in response_format.questions"}} |
| `azure/decision-1@swedencentral` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"response_format of type \"questions\" is required, pass the questions in response_format.questions"}} |
| `azure/gpt-5.4@francecentral` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"prompt_cache_breakpoint is not supported on this model"}} |
| `azure/gpt-5.4@swedencentral` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"prompt_cache_breakpoint is not supported on this model"}} |
| `azure/gpt-6-luna@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-luna@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-luna@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-luna@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6-sol@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-sol@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-sol@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6-sol@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-sol@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-sol@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-sol@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-sol@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-terra@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-terra@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-terra@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.1-terra@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-astra@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-astra@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-astra@polandcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-astra@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-astra@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-sol@francecentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-sol@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-sol@polandcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-sol@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.2-sol@westeurope` | `anthropic-messages` | Pass |
| `azure/gpt-6.3-astra@germanywestcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.3-astra@polandcentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.3-astra@swedencentral` | `anthropic-messages` | Pass |
| `azure/gpt-6.3-astra@westeurope` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-4-5@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-4-5@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-4-5@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-4-5@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-5-5@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-5-5@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-5-5@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-haiku-5-5@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-7@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-7@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-7@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-7@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-8@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-8@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-8@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-4-8@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5-5@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5-5@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5-5@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5-5@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-opus-5@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/claude-sonnet-4-6@eu-central-1` | `anthropic-messages` | Pass |
| `bedrock/claude-sonnet-4-6@eu-north-1` | `anthropic-messages` | Pass |
| `bedrock/claude-sonnet-4-6@eu-west-1` | `anthropic-messages` | Pass |
| `bedrock/claude-sonnet-4-6@eu-west-3` | `anthropic-messages` | Pass |
| `bedrock/kimi-k2.5@eu-north-1` | `openai-completions` | Pass |
| `bedrock/kimi-k2.5@eu-west-2` | `openai-completions` | Pass |
| `bedrock/minimax-m2.5@eu-central-1` | `openai-completions` | Pass |
| `bedrock/minimax-m2.5@eu-north-1` | `openai-completions` | Pass |
| `bedrock/minimax-m2.5@eu-south-1` | `openai-completions` | Failed: model_error. 401: {"origin":"provider","message":"The security token included in the request is invalid."} |
| `bedrock/minimax-m2.5@eu-west-1` | `openai-completions` | Pass |
| `inceptron/deepseek-v4.1-flash-1214` | `anthropic-messages` | Pass |
| `inceptron/kimi-k2.6` | `anthropic-messages` | Pass |
| `inceptron/kimi-k2.7-Code` | `anthropic-messages` | Pass |
| `lyceum/deepseek-v4.1-flash-1214` | `anthropic-messages` | Pass |
| `lyceum/kimi-k3.1-pro` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"field 'max_tokens' must not exceed 131072"}} |
| `melious/clef` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"this model does not output text; supported output formats: questions"}} |
| `melious/clef-flash` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"this model does not output text; supported output formats: questions"}} |
| `melious/deepseek-v4.1-flash-1214` | `anthropic-messages` | Pass |
| `melious/kimi-k3.1-pro` | `anthropic-messages` | Pass |
| `mistral/devstral-latest` | `openai-completions` | Pass |
| `mistral/glm-5-3` | `openai-completions` | Pass |
| `mistral/glm-5-4` | `openai-completions` | Pass |
| `mistral/mistral-5-flash` | `openai-completions` | Pass |
| `mistral/mistral-5-nano` | `openai-completions` | Pass |
| `mistral/mistral-large-4` | `openai-completions` | Pass |
| `mistral/mistral-medium-latest` | `openai-completions` | Pass |
| `mistral/mistral-small-latest` | `openai-completions` | Pass |
| `nebius/glm-5.4` | `openai-completions` | Pass |
| `nebius/inkling-2-small` | `openai-completions` | Pass |
| `nebius/kimi-k3` | `openai-completions` | Pass |
| `nebius/nemotron-3.5-lightning-30b-a3b` | `openai-completions` | Pass |
| `nebius/nousresearch/hermes-4-405b` | `openai-completions` | Failed: model_error. 404: {"origin":"provider","message":"The model `NousResearch/Hermes-4-405B` does not exist."} |
| `nebius/openai/gpt-oss-120b` | `openai-completions` | Pass |
| `nebius/qwen/qwen3-30b-a3b-instruct-2507` | `openai-completions` | Pass |
| `sference/clef` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"streaming is not supported by this provider, set stream to false"}} |
| `sference/deepseek-v4-flash-0731` | `anthropic-messages` | Pass |
| `sference/deepseek-v4.1-flash` | `anthropic-messages` | Pass |
| `sference/deepseek-v4.1-flash-1017` | `anthropic-messages` | Pass |
| `sference/deepseek-v4.1-flash-1214` | `anthropic-messages` | Pass |
| `sference/glm-5.2` | `anthropic-messages` | Pass |
| `sference/glm-5.3` | `anthropic-messages` | Pass |
| `sference/glm-5.3-flash` | `anthropic-messages` | Pass |
| `sference/mammoth-1` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"router","message":"streaming is not supported by this provider, set stream to false"}} |
| `tensorx/deepseek-v4-flash-0731` | `anthropic-messages` | Pass |
| `tensorx/deepseek-v4-pro-0424` | `anthropic-messages` | Pass |
| `tensorx/deepseek-v4.1-flash-1214` | `anthropic-messages` | Pass |
| `tensorx/glm-5.3` | `anthropic-messages` | Pass |
| `tensorx/glm-5.3-flash` | `anthropic-messages` | Pass |
| `tensorx/kimi-k2.7-code` | `anthropic-messages` | Pass |
| `tensorx/kimi-k3` | `anthropic-messages` | Pass |
| `tensorx/kimi-k3.1-pro` | `anthropic-messages` | Pass on follow-up (first prompt declined) |
| `tensorx/minimax-m3` | `anthropic-messages` | Pass |
| `tensorx/qwen3.8-flash-next` | `anthropic-messages` | Pass |
| `tensorx/qwen4-35b-a3b` | `anthropic-messages` | Pass |
| `vertex/claude-haiku-4-5@europe-west1` | `anthropic-messages` | Pass |
| `vertex/claude-haiku-5-5@eu` | `anthropic-messages` | Pass |
| `vertex/claude-opus-4-6@europe-west1` | `anthropic-messages` | Pass |
| `vertex/claude-opus-4-7@eu` | `anthropic-messages` | Pass |
| `vertex/claude-opus-4-8@eu` | `anthropic-messages` | Pass |
| `vertex/claude-opus-5@eu` | `anthropic-messages` | Pass |
| `vertex/claude-sonnet-4-6@europe-west1` | `anthropic-messages` | Pass |
| `vertex/claude-sonnet-5-5@eu` | `anthropic-messages` | Pass |
| `vertex/claude-sonnet-5@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-2.5-flash-image@europe-central2` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash-image@europe-north1` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash-image@europe-southwest1` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash-image@europe-west1` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash-image@europe-west4` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash-image@europe-west8` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Unable to submit request because it has a maxOutputTokens value of 65535 but the supported range is from 1 (inclusive) to 32769 (exclusive). Update the value and try again."}} |
| `vertex/gemini-2.5-flash@europe-west1` | `anthropic-messages` | Pass |
| `vertex/gemini-2.5-pro@europe-west1` | `anthropic-messages` | Pass |
| `vertex/gemini-3.1-flash-image@eu` | `anthropic-messages` | Failed: model_error. 400 {"error":{"origin":"provider","message":"Request contains an invalid argument."}} |
| `vertex/gemini-3.1-flash-lite@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-3.5-flash-lite@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-3.5-flash@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-3.7-flash@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-3.8-flash@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-4-argon@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-4-carbon@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-4-hydrogen@eu` | `anthropic-messages` | Pass |
| `vertex/gemini-4-neon@eu` | `anthropic-messages` | Pass |
