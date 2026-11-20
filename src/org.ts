/**
 * The organisation as code (spec §2, §3, §15; founder requirement M1).
 * Seeded into the database by `seedOrg`; the database is what runs, this file
 * is the reviewed default. Every department has: owner, persistent queue
 * (work_orders.department), subscriptions, schedules, heartbeat, retry policy.
 */
import type { Tx } from './db.ts';

export type Tier = 'rules' | 'local' | 'fast' | 'strong' | 'critical';

export interface DeptDef {
  id: string; name: string; lead: string; owner: string; charter: string; shareBp: number;
  retry?: { maxAttempts: number; backoffSeconds: number[] };
}
export interface RoleDef { id: string; dept: string; title: string; tier: Tier; seniority?: string; specialty?: string; tools: string[] }
export interface ScheduleDef { id: string; dept: string; workflow: string; cadence: string; overlap?: 'skip' | 'queue' }

export const DEPARTMENTS: DeptDef[] = [
  { id: 'executive', name: 'Executive', lead: 'exec.ceo_advisor', owner: 'founder', shareBp: 250, charter: 'Daily brief, weekly priorities, decision routing, cross-department coordination.' },
  { id: 'engineering', name: 'Engineering', lead: 'eng.cto', owner: 'founder', shareBp: 4500, charter: 'Scoped specs, reviewed changes, staging builds, release evidence. Accepts work from every department and improves Studio proactively.' },
  { id: 'reliability', name: 'Reliability', lead: 'rel.ops_lead', owner: 'founder', shareBp: 0, charter: 'Readiness, heartbeats, incidents, recovery and restore reports. Draws on the incident reserve.' },
  { id: 'security', name: 'Security', lead: 'sec.lead', owner: 'founder', shareBp: 0, charter: 'Alert triage, dependency scans, access review, restricted incidents. Draws on the incident reserve.' },
  { id: 'support', name: 'Customer experience', lead: 'cx.lead', owner: 'founder', shareBp: 1200, charter: 'Owns the customer conversation until closure. Replies from approved knowledge; links engineering cases.' },
  { id: 'complaints', name: 'Complaints', lead: 'co.lead', owner: 'founder', shareBp: 300, charter: 'Chronology, remedy recommendation under approved policy, customer updates. Never invents eligibility or admits liability.' },
  { id: 'finance', name: 'Finance', lead: 'fin.lead', owner: 'founder', shareBp: 1000, charter: 'Daily reconciliation, 13-week cash, monthly model and close pack. Never patches ledger amounts.' },
  { id: 'compliance', name: 'Legal and compliance', lead: 'lc.lead', owner: 'founder', shareBp: 500, charter: 'Obligations register, source monitoring, drafts and evidence. Determinations stay with named professionals.' },
  { id: 'growth', name: 'Marketing', lead: 'gr.lead', owner: 'founder', shareBp: 600, charter: 'Content queue, approved campaigns within caps, consent and suppression.' },
  { id: 'sales', name: 'Sales and partnerships', lead: 'sa.lead', owner: 'founder', shareBp: 400, charter: 'Salon CRM, approved outreach, onboarding follow-ups.' },
  { id: 'product', name: 'Product and design', lead: 'pr.lead', owner: 'founder', shareBp: 250, charter: 'Ranked opportunities, acceptance criteria, objectives into bounded engineering work.' },
  { id: 'knowledge', name: 'Knowledge and quality', lead: 'kq.lead', owner: 'founder', shareBp: 0, charter: 'Versioned knowledge, stale-source alerts, worker scorecards. Draws on the reserve.' },
];
/** 10% of the monthly AI budget stays unallocated: the incident/reserve pool (spec §15). */
export const RESERVE_DEPARTMENTS = ['reliability', 'security', 'knowledge'];

const r = (id: string, dept: string, title: string, tier: Tier, tools: string[], seniority = 'n/a', specialty = 'general'): RoleDef =>
  ({ id, dept, title, tier, tools, seniority, specialty });

export const ROLES: RoleDef[] = [
  r('exec.ceo_advisor', 'executive', 'CEO advisor', 'strong', ['read.summaries', 'case.create', 'decision.request']),
  r('exec.chief_of_staff', 'executive', 'Chief of staff', 'fast', ['read.summaries', 'report.write']),
  r('exec.planning_analyst', 'executive', 'Planning analyst', 'fast', ['read.summaries', 'report.write']),
  r('exec.reporting', 'executive', 'Reporting assistant', 'rules', ['read.summaries', 'report.write']),

  r('eng.cto', 'engineering', 'CTO (planner)', 'strong', ['read.repo', 'read.tasks', 'case.create', 'work.dispatch', 'merge.request'], 'senior', 'lead'),
  r('eng.senior_backend', 'engineering', 'Senior backend engineer', 'strong', ['repo.write.owned', 'checks.run'], 'senior', 'backend'),
  r('eng.senior_frontend', 'engineering', 'Senior frontend/mobile engineer', 'strong', ['repo.write.owned', 'checks.run'], 'senior', 'frontend'),
  r('eng.junior_backend', 'engineering', 'Junior backend engineer', 'fast', ['repo.write.owned', 'checks.run'], 'junior', 'backend'),
  r('eng.junior_frontend', 'engineering', 'Junior frontend/mobile engineer', 'fast', ['repo.write.owned', 'checks.run'], 'junior', 'frontend'),
  r('eng.qa', 'engineering', 'QA engineer', 'strong', ['checks.run', 'review.write'], 'senior', 'qa'),
  r('eng.reviewer', 'engineering', 'Independent code reviewer', 'critical', ['review.write'], 'senior', 'review'),
  r('eng.security_reviewer', 'engineering', 'Security reviewer', 'critical', ['review.write'], 'senior', 'security'),
  r('eng.release', 'engineering', 'Release engineer', 'rules', ['deploy.staging', 'merge.execute', 'deploy.production', 'pr.open'], 'senior', 'release'),

  r('rel.ops_lead', 'reliability', 'Operations lead', 'rules', ['incident.create', 'read.signals']),
  r('rel.monitor', 'reliability', 'Monitor analyst', 'rules', ['read.signals']),
  r('rel.incident_coord', 'reliability', 'Incident coordinator', 'fast', ['incident.create', 'case.update']),
  r('rel.backup_verifier', 'reliability', 'Backup verifier', 'rules', ['backup.verify']),

  r('sec.lead', 'security', 'Security lead', 'strong', ['incident.create', 'read.signals']),
  r('sec.triager', 'security', 'Alert triager', 'rules', ['read.signals', 'case.create']),
  r('sec.access_reviewer', 'security', 'Access reviewer', 'rules', ['read.access']),

  r('cx.lead', 'support', 'Support lead', 'fast', ['case.update', 'reply.send', 'handoff.create']),
  r('cx.triager', 'support', 'Inbox triager', 'rules', ['case.create', 'case.update']),
  r('cx.knowledge', 'support', 'Knowledge assistant', 'fast', ['read.knowledge', 'reply.draft']),
  r('cx.booking', 'support', 'Booking support assistant', 'fast', ['read.account_minimal', 'reply.draft']),

  r('co.lead', 'complaints', 'Resolution lead', 'strong', ['case.update', 'handoff.create', 'reply.draft', 'reply.send', 'refund.apply']),
  r('co.investigator', 'complaints', 'Case investigator', 'fast', ['case.update']),
  r('co.dispute', 'complaints', 'Dispute coordinator', 'fast', ['case.update', 'handoff.create']),

  r('fin.lead', 'finance', 'Finance lead', 'strong', ['read.finance', 'case.create', 'decision.request']),
  r('fin.recon', 'finance', 'Reconciliation analyst', 'rules', ['read.finance', 'case.create']),
  r('fin.fpa', 'finance', 'FP&A analyst', 'rules', ['read.finance', 'report.write']),
  r('fin.expense', 'finance', 'Expense controller', 'rules', ['read.finance']),
  r('fin.close', 'finance', 'Close assistant', 'rules', ['read.finance', 'report.write']),

  r('lc.lead', 'compliance', 'Compliance lead', 'strong', ['read.policies', 'draft.write', 'decision.request']),
  r('lc.source_monitor', 'compliance', 'Source monitor', 'rules', ['fetch.allowlisted', 'case.create']),
  r('lc.obligations', 'compliance', 'Obligations administrator', 'rules', ['obligation.update']),
  r('lc.drafter', 'compliance', 'Policy drafter', 'strong', ['draft.write']),
  r('lc.privacy', 'compliance', 'Privacy case coordinator', 'strong', ['case.update', 'emergency.notify']),

  r('gr.lead', 'growth', 'Growth lead', 'fast', ['campaign.schedule', 'post.publish', 'outreach.send']),
  r('gr.research', 'growth', 'Content researcher', 'fast', ['draft.write']),
  r('gr.copy', 'growth', 'Copywriter', 'fast', ['draft.write']),
  r('gr.channel', 'growth', 'Channel analyst', 'rules', ['read.analytics']),

  r('sa.lead', 'sales', 'Partnerships lead', 'fast', ['crm.update', 'outreach.send']),
  r('sa.research', 'sales', 'Lead researcher', 'fast', ['crm.update']),
  r('sa.onboarding', 'sales', 'Onboarding coordinator', 'rules', ['crm.update']),

  r('pr.lead', 'product', 'Product lead', 'strong', ['case.create', 'objective.propose']),
  r('pr.feedback', 'product', 'Feedback analyst', 'rules', ['read.cases']),
  r('pr.ux', 'product', 'UX researcher', 'fast', ['draft.write']),

  r('kq.lead', 'knowledge', 'Quality lead', 'rules', ['knowledge.review']),
  r('kq.curator', 'knowledge', 'Documentation curator', 'fast', ['knowledge.draft']),
  r('kq.eval', 'knowledge', 'Evaluation analyst', 'rules', ['read.runs']),
];

/** Every tool org.ts gives any role: the only tools a founder may add to a role. */
export const KNOWN_TOOLS: string[] = [...new Set(ROLES.flatMap((x) => x.tools))].sort();
/** Restricted mode keeps read tools only. */
export const isReadOnlyTool = (t: string) => t.startsWith('read.');
/** What a role may call: code-given tools, minus founder removals, plus founder additions (known tools only), then read-only when restricted. */
export function effectiveTools(base: string[], removed: string[], added: string[], restricted: boolean): string[] {
  const t = [...base.filter((x) => !removed.includes(x)), ...added.filter((x) => KNOWN_TOOLS.includes(x) && !base.includes(x))];
  return restricted ? t.filter(isReadOnlyTool) : t;
}

/** Spec §15, Australia/Sydney wall clock. weekly:<isoDay>:HH:MM, monthly:<day>:HH:MM. */
export const SCHEDULES: ScheduleDef[] = [
  { id: 'reliability.heartbeat', dept: 'reliability', workflow: 'reliability.check', cadence: 'every:300' },
  { id: 'support.ingest', dept: 'support', workflow: 'support.ingest', cadence: 'every:60' },
  { id: 'executive.handoff_sweep', dept: 'executive', workflow: 'executive.handoff_sweep', cadence: 'every:900' },
  { id: 'engineering.plan', dept: 'engineering', workflow: 'eng.plan', cadence: 'every:1800' },
  { id: 'finance.reconcile', dept: 'finance', workflow: 'finance.reconcile', cadence: 'daily:07:00' },
  { id: 'knowledge.freshness', dept: 'knowledge', workflow: 'knowledge.freshness', cadence: 'daily:07:00' },
  { id: 'executive.brief', dept: 'executive', workflow: 'executive.brief', cadence: 'daily:08:00' },
  { id: 'growth.campaigns', dept: 'growth', workflow: 'growth.publish', cadence: 'daily:09:00' },
  { id: 'sales.followups', dept: 'sales', workflow: 'sales.followups', cadence: 'daily:09:00' },
  { id: 'executive.budget_review', dept: 'executive', workflow: 'executive.budget_review', cadence: 'daily:18:00' },
  { id: 'finance.forecast', dept: 'finance', workflow: 'finance.forecast', cadence: 'weekly:1:08:00' },
  { id: 'product.weekly', dept: 'product', workflow: 'product.rank', cadence: 'weekly:1:08:00' },
  { id: 'executive.priorities', dept: 'executive', workflow: 'executive.priorities', cadence: 'weekly:1:08:30' },
  { id: 'compliance.sources', dept: 'compliance', workflow: 'compliance.sources', cadence: 'weekly:2:09:00' },
  { id: 'security.scan', dept: 'security', workflow: 'security.scan', cadence: 'weekly:3:09:00' },
  { id: 'knowledge.scorecards', dept: 'knowledge', workflow: 'knowledge.scorecards', cadence: 'weekly:3:09:30' },
  { id: 'finance.close', dept: 'finance', workflow: 'finance.close', cadence: 'monthly:3:09:00' },
  { id: 'reliability.restore_drill', dept: 'reliability', workflow: 'reliability.restore_drill', cadence: 'quarterly:1:10:00' },
  { id: 'finance.valuation', dept: 'finance', workflow: 'finance.valuation', cadence: 'quarterly:1:11:00' },
];

/**
 * Event subscriptions: event type → work order kinds. The dispatcher turns one
 * event into one work order per kind with idem key `<eventId>:<kind>`, so a
 * redelivered event cannot create a second work order.
 */
export const SUBSCRIPTIONS: Record<string, string[]> = {
  'support.request.received': ['support.triage'],
  'handoff.proposed': ['handoff.review'],
  'handoff.completed': ['handoff.result'],
  'handoff.rejected': ['handoff.result'],
  'engineering.request.accepted': ['eng.plan'],
  'worker.available': ['eng.plan'],
  'check.failed': ['eng.plan'],
  'objective.approved': ['eng.plan'],
  'incident.opened': ['reliability.coordinate'],
  'incident.reopened': ['reliability.coordinate'],
  'finance.exception.opened': ['finance.route_exception'],
  'complaint.opened': ['complaints.investigate'],
  'compliance.source_changed': ['compliance.assess'],
  'feedback.received': ['product.aggregate'],
  'eng.task.verified': ['eng.release'],
  'release.deployed': ['eng.post_release'],
};

export const KIND_DEPARTMENT: Record<string, string> = {
  'support.triage': 'support', 'support.ingest': 'support', 'support.reply': 'support',
  'eng.plan': 'engineering', 'eng.implement': 'engineering', 'eng.review': 'engineering', 'eng.release': 'engineering', 'eng.post_release': 'engineering',
  'reliability.check': 'reliability', 'reliability.coordinate': 'reliability', 'reliability.restore_drill': 'reliability',
  'finance.reconcile': 'finance', 'finance.forecast': 'finance', 'finance.route_exception': 'finance', 'finance.close': 'finance', 'finance.valuation': 'finance',
  'complaints.investigate': 'complaints', 'compliance.sources': 'compliance', 'compliance.assess': 'compliance',
  'growth.publish': 'growth', 'sales.followups': 'sales', 'product.rank': 'product', 'product.aggregate': 'product',
  'security.scan': 'security', 'knowledge.freshness': 'knowledge', 'knowledge.scorecards': 'knowledge',
  'executive.brief': 'executive', 'executive.priorities': 'executive', 'executive.handoff_sweep': 'executive', 'executive.budget_review': 'executive',
};
/** Kind → role that executes it (the department's queue owner for that work). */
export const KIND_ROLE: Record<string, string> = {
  'support.triage': 'cx.triager', 'support.ingest': 'cx.triager', 'support.reply': 'cx.lead',
  'eng.plan': 'eng.cto', 'eng.implement': 'eng.senior_backend', 'eng.review': 'eng.reviewer', 'eng.release': 'eng.release', 'eng.post_release': 'eng.release',
  'reliability.check': 'rel.monitor', 'reliability.coordinate': 'rel.incident_coord', 'reliability.restore_drill': 'rel.backup_verifier',
  'finance.reconcile': 'fin.recon', 'finance.forecast': 'fin.fpa', 'finance.route_exception': 'fin.lead', 'finance.close': 'fin.close', 'finance.valuation': 'fin.fpa',
  'complaints.investigate': 'co.investigator', 'compliance.sources': 'lc.source_monitor', 'compliance.assess': 'lc.lead',
  'growth.publish': 'gr.lead', 'sales.followups': 'sa.onboarding', 'product.rank': 'pr.feedback', 'product.aggregate': 'pr.feedback',
  'security.scan': 'sec.triager', 'knowledge.freshness': 'kq.lead', 'knowledge.scorecards': 'kq.eval',
  'executive.brief': 'exec.reporting', 'executive.priorities': 'exec.ceo_advisor', 'executive.handoff_sweep': 'exec.reporting', 'executive.budget_review': 'exec.reporting',
};

export async function seedOrg(tx: Tx): Promise<void> {
  for (const d of DEPARTMENTS) {
    await tx`INSERT INTO departments (id, name, lead_role, owner, charter, budget_share_bp, retry_policy)
      VALUES (${d.id}, ${d.name}, ${d.lead}, ${d.owner}, ${d.charter}, ${d.shareBp}, ${tx.json((d.retry ?? { maxAttempts: 3, backoffSeconds: [30, 300, 1800] }) as never)})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, lead_role = EXCLUDED.lead_role, charter = EXCLUDED.charter`;
  }
  for (const x of ROLES) {
    await tx`INSERT INTO roles (id, department_id, title, tier, seniority, specialty, tools)
      VALUES (${x.id}, ${x.dept}, ${x.title}, ${x.tier}, ${x.seniority ?? 'n/a'}, ${x.specialty ?? 'general'}, ${x.tools})
      ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, tier = EXCLUDED.tier, tools = EXCLUDED.tools`;
  }
  for (const s of SCHEDULES) {
    await tx`INSERT INTO schedules (id, department, workflow, cadence, overlap)
      VALUES (${s.id}, ${s.dept}, ${s.workflow}, ${s.cadence}, ${s.overlap ?? 'skip'})
      ON CONFLICT (id) DO UPDATE SET workflow = EXCLUDED.workflow, cadence = EXCLUDED.cadence`;
  }
}
