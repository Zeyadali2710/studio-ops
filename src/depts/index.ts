import { dept as executive } from './executive.ts';
import { dept as engineering } from './engineering.ts';
import { dept as reliability } from './reliability.ts';
import { dept as security } from './security.ts';
import { dept as support } from './support.ts';
import { dept as complaints } from './complaints.ts';
import { dept as finance } from './finance.ts';
import { dept as compliance } from './compliance.ts';
import { dept as growth } from './growth.ts';
import { dept as sales } from './sales.ts';
import { dept as product } from './product.ts';
import { dept as knowledge } from './knowledge.ts';
import type { DeptModule } from './types.ts';
import { safePanel, type Raw } from '../ui.ts';

const modules: Record<string, DeptModule> = { executive, engineering, reliability, security, support, complaints, finance, compliance, growth, sales, product, knowledge };

/**
 * Safety net: a throw anywhere in a department view becomes a labelled error panel inside the shell (HTTP 200, rest of the chrome intact)
 * instead of failing the page. Panels inside a view wrap their own loads with safePanel so one failure does not take the view down.
 */
export const DEPT_MODULES: Record<string, DeptModule> = Object.fromEntries(Object.entries(modules).map(([id, m]) => {
  const guard = <A extends unknown[]>(name: string, fn: (...a: A) => Promise<Raw | null>) => async (...a: A): Promise<Raw | null> => {
    try { return await fn(...a); } catch (e) { return safePanel(name, () => { throw e; }, { id: `${id}.${name}` }); }
  };
  return [id, { overview: m.overview && guard('overview', m.overview), tab: m.tab && guard('tab', m.tab) } satisfies DeptModule];
}));
