// Direct client factory: pick the protocol-specific client for a DSH route,
// or return null so the caller falls back to ctx.llm.stream.
import { findProviderConfig, resolveApiKey } from './fast-client-config.js'
import { GoogleGenerativeAIClient } from './fast-client-gemini.js'
import { FastOpenAIClient } from './fast-client-openai.js'
import { ResponsesClient } from './fast-client-responses.js'

/**
 * Build a direct client for this route, or null when the route uses a protocol
 * we do not speak directly (openai-completions / openai-responses /
 * google-generative-ai are supported) or its key cannot be read.
 */
export async function createFastClient({ ctx, provider, model, reasoningEffort, config }) {
  const cfg = config || findProviderConfig(provider)
  if (!cfg || !cfg.baseURL) return null
  // Follow the protocol declared on the user's route; never guess one when
  // `api` is absent, and let DSH handle protocols we do not speak directly.
  const api = String(cfg.api || '').trim().toLowerCase()
  let Client
  if (api === 'openai-completions') Client = FastOpenAIClient
  else if (api === 'openai-responses') Client = ResponsesClient
  else if (api === 'google-generative-ai') Client = GoogleGenerativeAIClient
  else return null
  const apiKey = await resolveApiKey(ctx, cfg.apiKeyEnv)
  if (!apiKey) return null
  return new Client({ baseURL: cfg.baseURL, apiKey, model, reasoningEffort })
}
