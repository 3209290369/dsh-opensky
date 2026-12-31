// OpenAI chat completions request body builder (messages, tools and reasoning effort).
import { toOpenAIMessages } from './fast-client-config.js'

export function buildOpenAIBody({ model, reasoningEffort, messages, tools, imageData }) {
  const body = {
    model,
    messages: toOpenAIMessages(messages, imageData),
    stream: true,
    stream_options: { include_usage: true },
  }
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
    body.tool_choice = 'auto'
  }
  const effort = reasoningEffort
  if (effort && effort !== 'off') body.reasoning_effort = effort
  return body
}