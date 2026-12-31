// Direct, low-latency streaming client for OpenAI-compatible chat completion
// gateways, used by opensky_live to skip DSH's generic llm.stream pipeline.
// Public facade: protocol clients and factory live in runtime/fast-client-*.js.
export {
  parseProviderFromPatch, profileDirs, findProviderConfig, readCredentialMap,
  resolveApiKey, toOpenAIMessages,
} from './runtime/fast-client-config.js'
export { sseData } from './runtime/fast-client-transport.js'
export { toGeminiContents, GoogleGenerativeAIClient } from './runtime/fast-client-gemini.js'
export { abortableRelay, hedgedStream } from './runtime/stream-hedge.js'
export { FastOpenAIClient } from './runtime/fast-client-openai.js'
export { ResponsesClient } from './runtime/fast-client-responses.js'
export { createFastClient } from './runtime/fast-client-factory.js'
