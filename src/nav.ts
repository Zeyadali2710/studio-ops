/**
 * Studio Ops 2.0 sitemap: the single source of truth for the sidebar, department tab bars, command menu,
 * docs/redesign-03/SITEMAP.md and the nav tests. Department ids are the org.ts ids (support = Customer Experience,
 * growth = Marketing, compliance = Legal & Compliance, and so on).
 */

export const slug = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export interface NavItem { id: string; label: string; href: string; icon: string; /** paths that also light this item */ also?: RegExp }
export interface NavGroup { id: 'command' | 'departments' | 'system'; label: string; items: NavItem[] }

/** Tabs per department, exactly as specified. The first tab is the Overview and the default. */
export const DEPT_TABS: Record<string, string[]> = {
  executive: ['Overview', 'Objectives', 'Company Plan', 'Briefings', 'Decisions', 'Advisor'],
  engineering: ['Overview', 'Roadmap', 'Work Board', 'Reviews', 'Releases', 'Runs', 'Advisor'],
  reliability: ['Overview', 'Services', 'Incidents', 'Performance', 'Backups & Recovery', 'Runbooks', 'Advisor'],
  security: ['Overview', 'Findings', 'Investigations', 'Access', 'Dependencies', 'Policies', 'Advisor'],
  support: ['Overview', 'Inbox', 'Tickets', 'Service Quality', 'Help Content', 'Advisor'],
  complaints: ['Overview', 'Active Cases', 'Resolutions', 'Disputes', 'Trends', 'Advisor'],
  finance: ['Overview', 'Cash Flow', 'Forecasts', 'Reconciliation', 'Expenses', 'Valuation', 'Reports', 'Advisor'],
  compliance: ['Overview', 'Obligations', 'Policies', 'Reviews', 'Privacy Cases', 'Documents', 'Advisor'],
  growth: ['Overview', 'Calendar', 'Campaigns', 'Content Studio', 'Channels', 'Analytics', 'Advisor'],
  sales: ['Overview', 'Pipeline', 'Leads', 'Accounts', 'Outreach', 'Onboarding', 'Advisor'],
  product: ['Overview', 'Feedback', 'Opportunities', 'Roadmap', 'Experiments', 'Design Library', 'Advisor'],
  knowledge: ['Overview', 'Knowledge Library', 'Evaluations', 'Quality Trends', 'Documentation', 'Change Review', 'Advisor'],
};

/** Sidebar label per department (the prompt's names; org.ts keeps its own names for data). */
export const DEPT_NAV: { id: string; label: string; icon: string }[] = [
  { id: 'executive', label: 'Executive', icon: 'work' },
  { id: 'engineering', label: 'Engineering', icon: 'engineering' },
  { id: 'reliability', label: 'Reliability', icon: 'incidents' },
  { id: 'security', label: 'Security', icon: 'alert' },
  { id: 'support', label: 'Customer Experience', icon: 'support' },
  { id: 'complaints', label: 'Complaints', icon: 'messages' },
  { id: 'finance', label: 'Finance', icon: 'finance' },
  { id: 'compliance', label: 'Legal & Compliance', icon: 'compliance' },
  { id: 'growth', label: 'Marketing', icon: 'growth' },
  { id: 'sales', label: 'Sales & Partnerships', icon: 'chart' },
  { id: 'product', label: 'Product & Design', icon: 'grid' },
  { id: 'knowledge', label: 'Knowledge & Quality', icon: 'knowledge' },
];

export const tabsOf = (dept: string) => (DEPT_TABS[dept] ?? []).map((label) => ({ label, slug: slug(label) }));
/** Resolve `?tab=`; unknown slugs return null (the page 404s). The legacy tabs queue/team/setup/chat stay routable but are not in the bar. */
export const LEGACY_DEPT_TABS = ['queue', 'team', 'setup', 'chat'] as const;
export function resolveTab(dept: string, raw: unknown): string | null {
  const t = tabsOf(dept); const want = typeof raw === 'string' && raw ? raw : t[0]?.slug;
  if (!t.length) return null;
  if (t.some((x) => x.slug === want)) return want!;
  return (LEGACY_DEPT_TABS as readonly string[]).includes(String(want)) ? String(want) : null;
}

/** Legacy data screens claimed by the department that now owns them, so they keep an active indicator. */
const LEGACY_ALSO: Record<string, RegExp | undefined> = {
  engineering: /^\/(engineering|work|releases)(\/|$)/, support: /^\/support(\/|$)/, finance: /^\/finance(\/|$)/,
  compliance: /^\/compliance(\/|$)/, growth: /^\/growth(\/|$)/, knowledge: /^\/knowledge(\/|$)/,
};

export const NAV: NavGroup[] = [
  { id: 'command', label: 'Command Centre', items: [
    { id: 'hq', label: 'Headquarters', href: '/overview', icon: 'home' },
    { id: 'attention', label: 'Needs Your Attention', href: '/attention', icon: 'bell', also: /^\/(decisions|incidents)(\/|$)/ },
    { id: 'workforce', label: 'AI Workforce', href: '/workforce', icon: 'team', also: /^\/(agents|conversations)(\/|$)/ },
  ] },
  { id: 'departments', label: 'Departments', items: DEPT_NAV.map((d) => ({ id: d.id, label: d.label, href: `/departments/${d.id}`, icon: d.icon, also: LEGACY_ALSO[d.id] })) },
  { id: 'system', label: 'System', items: [
    { id: 'settings', label: 'Settings', href: '/settings', icon: 'settings', also: /^\/policies\// },
    { id: 'audit', label: 'Audit History', href: '/audit', icon: 'audit' },
    { id: 'handbook', label: 'Handbook', href: '/handbook', icon: 'info' },
  ] },
];

export const flatNav = () => NAV.flatMap((g) => g.items);
export const isActive = (it: NavItem, path: string) => path === it.href || path.startsWith(it.href + '/') || !!it.also?.test(path);
export const activeItem = (path: string) => flatNav().find((i) => isActive(i, path));
