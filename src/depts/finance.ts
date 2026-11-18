import type { DeptModule } from './types.ts';
import { html } from '../ui.ts';

/**
 * Finance workspace: the department tabs reuse the live finance renderers (actual ledger, Stripe and bank data; forecasts on placeholder
 * assumptions, labelled as such). Imported lazily because dashboard.ts imports this module.
 */
const TAB: Record<string, string> = { 'cash-flow': 'cash-flow', forecasts: 'forecast', reconciliation: 'reconciliation', expenses: 'expenses', valuation: 'valuation', reports: 'reports' };
const links = html`<p class="hint">Finance work queue, team and schedules: <a href="/departments/finance?tab=queue">queue</a> · <a href="/departments/finance?tab=team">team</a> · <a href="/departments/finance?tab=setup">setup</a></p>`;

async function embed(sql: Parameters<NonNullable<DeptModule['overview']>>[0], s: Parameters<NonNullable<DeptModule['overview']>>[1], tab: string) {
  const { finance } = await import('../dashboard.ts');
  const o = await finance(sql, s, { tab, embedded: '1' });
  return html`${'body' in o ? o.body : o}${links}`;
}
export const dept: DeptModule = {
  overview: (sql, s) => embed(sql, s, 'overview'),
  tab: async (sql, s, slug) => TAB[slug] ? embed(sql, s, TAB[slug]!) : null,
};
