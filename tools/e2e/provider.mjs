import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Secrets stay in process memory; manifests contain only model/protocol/host. */
export function loadProvider(configPath) {
  if (!configPath) {
    if (!process.env.XINGTUAN_EVAL_MODEL) throw Error('missing-model-config');
    return { model: process.env.XINGTUAN_EVAL_MODEL, baseUrl: process.env.XINGTUAN_EVAL_BASE_URL,
      token: process.env.XINGTUAN_EVAL_API_KEY, protocol: process.env.XINGTUAN_EVAL_PROTOCOL ?? 'chat' };
  }
  const cfg = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const env = {};
  for (const line of readFileSync(join(dirname(configPath), '.env'), 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  const secretName = String(cfg.secret ?? '').replace(/^\$\{(.*)\}$/, '$1');
  const token = process.env[secretName] || env[secretName] || (Object.keys(env).length === 1 ? Object.values(env)[0] : '');
  return { model: cfg.spec?.model, baseUrl: cfg.baseUrl, token, protocol: cfg.options?.protocol ?? 'chat',
    reasoningEffort: cfg.spec?.reasoningEffort };
}

export function providerManifest(provider) {
  const url = new URL(provider.baseUrl);
  return { model: provider.model, host: url.host, protocol: provider.protocol, reasoningEffort: provider.reasoningEffort ?? null };
}

export async function requestModel(provider, messages, tools = [], options = {}) {
  if (!provider.model || !provider.baseUrl) throw Error('missing-model-config');
  const anthropic = provider.protocol === 'anthropic';
  const base = provider.baseUrl.replace(/\/$/, '').replace(/\/v1$/, '');
  const endpoint = `${base}/v1/${anthropic ? 'messages' : 'chat/completions'}`;
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const body = anthropic
    ? { model: provider.model, max_tokens: options.maxTokens ?? 900, system,
        messages: messages.filter((m) => m.role !== 'system'),
        ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) }
    : { model: provider.model, max_tokens: options.maxTokens ?? 1200, temperature: 0,
        messages, ...(provider.reasoningEffort ? { reasoning_effort: provider.reasoningEffort } : {}),
        ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}) };
  let response;
  try {
    response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json',
      ...(provider.token ? { authorization: `Bearer ${provider.token}`, 'x-api-key': provider.token } : {}),
      ...(anthropic ? { 'anthropic-version': '2023-06-01' } : {}) }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 45000) });
  } catch (error) { throw Error(`model-network:${error.cause?.code ?? error.name}`); }
  // Do not log arbitrary provider error bodies: they can contain account details.
  if (!response.ok) throw Error(`model-http:${response.status}`);
  const data = await response.json();
  if (anthropic) {
    if (!Array.isArray(data.content)) throw Error('model-invalid-response');
    if (data.stop_reason === 'max_tokens') throw Error('model-truncated');
    return { protocol: 'anthropic', raw: data.content, model: data.model, usage: data.usage,
      text: data.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'),
      calls: data.content.filter((part) => part.type === 'tool_use').map((part) => ({ id: part.id, name: part.name, args: part.input })) };
  }
  const choice = data.choices?.[0];
  if (!choice?.message) throw Error('model-invalid-response');
  if (choice.finish_reason === 'length') throw Error('model-truncated');
  const message = choice.message;
  return { protocol: 'chat', raw: message, model: data.model, usage: data.usage, text: message.content ?? '',
    calls: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, args: JSON.parse(call.function.arguments || '{}') })) };
}
