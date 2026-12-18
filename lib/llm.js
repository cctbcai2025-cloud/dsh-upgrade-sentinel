// Free-model helper for dsh-upgrade-sentinel.
// Decision-making stays deterministic; this module only turns a repair report into a fluent
// Chinese narration using the user's free models. Never throws: on any failure it returns null.

const DEFAULT_CHAIN = ['our-free-model', 'our-free-model-region', 'custom-agnes'];
const DEFAULT_MODEL = { 'our-free-model': null, 'our-free-model-region': null, 'custom-agnes': 'agnes-2.5-pro-alpha' };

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

// Try the chain in order; return { text, provider, model } from the first success.
export async function narrate(ctx, prompt, config, log) {
  if (config?.llmNarration === false) return null;
  const chain = Array.isArray(config?.llmChain) && config.llmChain.length ? config.llmChain : DEFAULT_CHAIN;
  for (const provider of chain) {
    const configured = config?.llmModels?.[provider] ?? DEFAULT_MODEL[provider];
    const model = await pickModel(ctx, provider, configured);
    try {
      let text = '';
      for await (const chunk of ctx.llm.stream({
        provider, model,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
        if (chunk?.type === 'text' && typeof chunk.text === 'string') text += chunk.text;
      }
      if (text.trim()) return { text: text.trim(), provider, model };
    } catch (e) {
      log?.warn?.(`upgrade-sentinel: LLM ${provider} failed: ${e?.message || e}`);
    }
  }
  return null;
}

// Build a compact, deterministic prompt from a guardian report. The model only paraphrases.
export function narrationPrompt(report) {
  const lines = [
    '你是 DeepSeek Harness 插件升級哨兵。请把下面这星期/这次启动的修復結果，用流暢繁體中文寫成一段 3-5 句的摘要。',
    '只做重述，不要新增任何判斷或動作；不要使用條列符號；保留插件名稱與版本號。',
    `目前 DSH 版本：${report.runtime ?? '未知'}。`
  ];
  const acts = (report.actions || []).map((a) => {
    const map = { updated: '更新', exempted: '加入相容層豁免', disabled: '停用', 'conflict-to-compat-layer': '衝突移入相容層', replaced: '替換', 'awaiting-author': '等待作者更新' };
    return `- ${a.pkg ?? a.package ?? '?'}：${map[a.op] ?? a.op}${a.from ? ` ${a.from}` : ''}${a.to ? ` → ${a.to}` : ''}${a.reason ? `（${a.reason}）` : ''}`;
  });
  lines.push(`執行的動作（${acts.length}）：`, ...(acts.length ? acts : ['- 本次無需處理']));
  if (report.warnings?.length) lines.push('警告：', ...report.warnings.map((w) => `- ${w}`));
  return lines.join('\n');
}
