'use strict';
// Direct cloud chat has no reliable per-call cost reconciliation yet. It may
// not bypass a configured cap just because it does not use the durable queue.
async function providerBudgetGuard(provider, readBudgets) {
  if (['qwen', 'local'].includes(provider)) return { allowed: true, accounting: 'local' };
  if (!['chatgpt', 'claude', 'gemini'].includes(provider)) return { allowed: false, error: 'Unknown chat model. Nothing was sent.' };
  let state;
  try { state = await readBudgets(); } catch {
    return { allowed: false, error: 'Cannot read your spending caps (budgets.json). Cloud chat was not sent; use local Qwen.' };
  }
  if (!state || state.ok === false || !Array.isArray(state.budgets)) {
    return { allowed: false, error: 'Budget configuration is unavailable. Cloud chat was not sent; use local Qwen.' };
  }
  const caps = state.budgets.filter(cap => cap && ['app', '_all', provider].includes(cap.key) && (cap.limit_usd != null || cap.limit_tokens != null));
  if (caps.length) return {
    allowed: false,
    error: 'This cloud chat route is unmetered and cannot safely enforce your configured spending/token cap. Nothing was sent. Use local Qwen; cloud chat needs a reconciled metering adapter before it can run under caps.'
  };
  return { allowed: true, accounting: 'unmetered' };
}
module.exports = { providerBudgetGuard };
