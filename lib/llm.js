// Free-model helper for dsh-upgrade-sentinel.
// Decision-making stays deterministic; this module only turns a repair report into a fluent
// Chinese narration using the user's free models. Never throws: on any failure it returns null.

const DEFAULT_CHAIN = ['our-free-model', 'our-free-model-region', 'custom-agnes'];
const DEFAULT_MODEL = { 'our-free-model': null, 'our-free-model-region': null, 'custom-agnes': 'agnes-2.5-pro-alpha' };

// Narration is a short summary, not a long generation. 3072 tokens is plenty and keeps us
// well inside the free model's output budget so max-tokens truncation almost never happens.
const DEFAULT_MAX_TOKENS = 3072;
const DEFAULT_TIMEOUT_MS = 25000;

// Resolve a concrete model id: explicit config > first advertised model > null (service default).
async function pickModel(ctx, provider, configured) {
  if (configured) return configured;
  try {
    const models = await ctx.llm.listModels?.(provider);
    const list = Array.isArray(models) ? models : (models?.models ?? models?.items ?? []);
    const first = list.find((m) => m && (typeof m === 'string' || m.id));
    return typeof first === 'string' ? first : (first?.id ?? null);
  } catch { return null; }
}

// Only pass an explicit reasoning effort when the model truly declares a non-empty effort menu.
// Otherwise the adapter (or the harness) may reject an unsupported effort before provider I/O.
async function pickReasoningEffort(ctx, provider, model, signal) {
  try {
    const info = await ctx.llm.resolveModelInfo?.(provider, model, signal);
    if (info?.reasoning?.efforts?.length) {
      return info.reasoning.defaultEffort ?? info.reasoning.efforts[0].id;
    }
  } catch { /* unknown capabilities → do not force an effort */ }
  return null;
}

// Surface only machine-safe facts for logs: never the prompt, never credentials, never full responses.
function failureDetail(e) {
  const code = e?.code || e?.failure?.code || (e?.name ? String(e.name) : '');
  const msg = String(e?.message || e || '').slice(0, 200);
  return code ? `${code}: ${msg}` : msg;
}

// Try the chain in order; return { text, provider, model } from the first success.
// Handles terminal finish chunks, error/aborted/max-tokens failures, empty text, timeout, and fallback.
export async function narrate(ctx, prompt, config, log) {
  if (config?.llmNarration === false) return null;
  const chain = Array.isArray(config?.llmChain) && config.llmChain.length ? config.llmChain : DEFAULT_CHAIN;
  const timeoutMs = Number.isFinite(Number(config?.llmTimeoutMs)) ? Number(config.llmTimeoutMs) : DEFAULT_TIMEOUT_MS;

  for (const provider of chain) {
    const configured = config?.llmModels?.[provider] ?? DEFAULT_MODEL[provider];
    const model = await pickModel(ctx, provider, configured);
    const controller = new AbortController();
    let timer = null;
    try {
      timer = setTimeout(() => controller.abort(), timeoutMs);
      const signal = controller.signal;
      const reasoningEffort = await pickReasoningEffort(ctx, provider, model, signal);

      let text = '';
      let finished = false;
      let finishKind = null;
      let failure = null;
      const streamArgs = {
        provider,
        model,
        signal,
        maxTokens: DEFAULT_MAX_TOKENS,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      };
      if (reasoningEffort) streamArgs.reasoningEffort = reasoningEffort;

      for await (const chunk of ctx.llm.stream(streamArgs)) {
        if (signal.aborted) break;
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
        else if (chunk?.type === 'text' && typeof chunk.text === 'string') text += chunk.text;
        else if (chunk?.type === 'finish') {
          finished = true;
          finishKind = chunk.reason?.kind || null;
          failure = chunk.reason?.failure || null;
        }
      }
      clearTimeout(timer);
      timer = null;

      if (signal.aborted) {
        log?.warn?.(`upgrade-sentinel: LLM ${provider} timed out after ${timeoutMs}ms`);
        continue;
      }
      if (!finished && !text.trim()) {
        log?.warn?.(`upgrade-sentinel: LLM ${provider} no terminal chunk and no text`);
        continue;
      }
      if (finishKind === 'error' || finishKind === 'aborted') {
        log?.warn?.(`upgrade-sentinel: LLM ${provider} ${finishKind}: ${failureDetail(failure)}`);
        continue;
      }
      if (finishKind === 'max-tokens') {
        log?.warn?.(`upgrade-sentinel: LLM ${provider} hit output limit; partial text discarded`);
        continue;
      }
      if (!text.trim()) {
        log?.warn?.(`upgrade-sentinel: LLM ${provider} returned empty text`);
        continue;
      }
      return { text: text.trim(), provider, model };
    } catch (e) {
      if (timer) clearTimeout(timer);
      log?.warn?.(`upgrade-sentinel: LLM ${provider} failed: ${failureDetail(e)}`);
    }
  }
  return null;
}

// Build a compact, deterministic prompt from a guardian report. The model only paraphrases.
export function narrationPrompt(report) {
  const lines = [
    '你是 DeepSeek Harness 插件升級哨兵。請把下面這次啟動的修復結果，用流暢繁體中文寫成一段 3-5 句的摘要。',
    '只做重述，不要新增任何判斷或動作；不要使用條列符號；保留插件名稱與版本號。',
    `目前 DSH 版本：${report.runtime ?? '未知'}。`,
  ];
  const map = {
    updated: '更新', exempted: '加入相容層豁免', disabled: '停用',
    'conflict-to-compat-layer': '衝突移入相容層', replaced: '替換',
    'awaiting-author': '等待作者更新', 'translation-build-queued': '排程建置翻譯相容層',
    'replaced-import-failed': '匯入失敗插件已替換',
  };
  const acts = (report.actions || []).map((a) => {
    const key = a.op;
    return `- ${a.pkg ?? a.package ?? '?'}: ${map[key] ?? key}${a.from ? ` ${a.from}` : ''}${a.to ? ` → ${a.to}` : ''}${a.reason ? `（${a.reason}）` : ''}`;
  });
  lines.push(`執行的動作（${acts.length}）：`, ...(acts.length ? acts : ['- 本次無需處理']));
  if (report.warnings?.length) lines.push('警告：', ...report.warnings.map((w) => `- ${w}`));
  if (report.notes?.length) lines.push('註記：', ...report.notes.map((n) => `- ${n}`));
  return lines.join('\n');
}
