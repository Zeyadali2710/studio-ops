/** Growth, sales, product, knowledge and executive demo data. Channel metrics are deliberately not seeded: a DB trigger refuses a measured value for a channel that is not connected. */
import { digest } from '../../src/db.ts';
import { type Ctx, SRC, P, key, HOUR, DAY, day, ago, ahead, json, id, mkCase } from './tag.ts';

// [slug, name, consent, suppressedReason, stage, fit]
const SALONS: [string, string, string, string | null, string, number][] = [
  ['a', 'Harbour Cuts', 'express', null, 'live', 90], ['b', 'Northside Barbers', 'express', null, 'onboarding', 82], ['c', 'Velvet Room Salon', 'express', null, 'qualified', 76],
  ['d', 'Fade Factory', 'inferred', null, 'qualified', 70], ['e', 'The Clipper Co', 'inferred', null, 'contacted', 64], ['f', 'Crown & Comb', 'express', null, 'contacted', 58],
  ['g', 'Shear Bliss', 'inferred', null, 'lead', 52], ['h', 'Mane Street', 'none', null, 'lead', 45], ['i', 'Edge Studio', 'express', 'Asked to stop contact', 'lost', 40],
  ['j', 'Beard & Co', 'express', null, 'live', 88], ['k', 'Tidy Tops', 'inferred', null, 'qualified', 60], ['l', 'Glow Lounge', 'express', null, 'lost', 35],
];

export async function seedContacts(c: Ctx): Promise<void> {
  for (const [slug, name, consent, supp, stage, fit] of SALONS) {
    const [row] = await c.tx<{ id: string }[]>`INSERT INTO contacts (kind, name, email, consent_basis, consent_source, suppressed, suppressed_reason, stage, fit, owner, last_touch_at, next_action, source, demo)
      VALUES ('salon', ${P + name}, ${`demo.salon.${slug}@example.test`}, ${consent}, ${consent === 'none' ? null : 'demo-seed signup form'}, ${supp != null}, ${supp}, ${stage}, ${fit}, 'sa.lead', ${ago(c, (fit % 9 + 1) * DAY)}, ${stage === 'lost' ? null : 'Follow up'}, ${SRC}, true)
      ON CONFLICT DO NOTHING RETURNING id`;
    const contactId = row?.id ?? (await c.tx<{ id: string }[]>`SELECT id FROM contacts WHERE lower(email) = ${`demo.salon.${slug}@example.test`}`)[0]!.id;
    c.ids.set(`contact:${slug}`, contactId);
  }
}

export async function seedMarketing(c: Ctx): Promise<void> {
  const tx = c.tx;
  const aud = async (name: string, desc: string, channel: string, def: Record<string, unknown>) => {
    const [r] = await tx<{ id: string }[]>`INSERT INTO audiences (name, description, channel, definition, created_by) VALUES (${P + name}, ${desc}, ${channel}, ${json(c, def)}, ${SRC}) ON CONFLICT (name) DO NOTHING RETURNING id`;
    return r?.id ?? (await tx<{ id: string }[]>`SELECT id FROM audiences WHERE name = ${P + name}`)[0]!.id;
  };
  const aQual = await aud('Qualified salons', 'Qualified or contacted salons with fit 60+', 'email', { stages: ['qualified', 'contacted'], minFit: 60 });
  const aLead = await aud('New leads', 'Fresh leads, any fit', 'email', { stages: ['lead'] });
  await aud('Social followers', 'Social channel audience (definition only; channel not connected)', 'social', { sources: ['social'] });

  const camps: [string, string, string, string, number, number, number, string, string][] = [
    ['c1', 'Salon onboarding sequence', 'email', 'running', 3, 0, 0, 'Book ten onboarding calls', aQual],
    ['c2', 'New lead nurture', 'email', 'approved', 2, 0, 0, 'Convert leads to calls', aLead],
    ['c3', 'Spring social push', 'social', 'draft', 4, 25_000, 0, 'Reach new salons', aLead],
    ['c4', 'Partner referral thank-you', 'email', 'done', 1, 0, 0, 'Thank referrers', aQual],
    ['c5', 'Paused promo test', 'social', 'paused', 3, 15_000, 9_500, 'Test a promo', aLead],
  ];
  for (const [k, name, channel, status, cap, spendCap, spend, goal, audId] of camps) {
    const [have] = await tx<{ id: string }[]>`SELECT id FROM campaigns WHERE name = ${P + name}`;
    const [r] = have ? [] : await tx<{ id: string }[]>`INSERT INTO campaigns (name, channel, status, weekly_post_cap, weekly_spend_cap_cents, spend_cents, goal, demo, audience_id)
      VALUES (${P + name}, ${channel}, ${status}, ${cap}, ${spendCap}, ${spend}, ${goal}, true, ${audId}) RETURNING id`;
    c.ids.set(`campaign:${k}`, (r ?? have)!.id);
    if (r) {
      for (const [i, slug] of ['b', 'c', 'd'].entries())
        await tx`INSERT INTO campaign_items (campaign_id, contact_id, scheduled_for, content, claims_checked, state, reject_reason) VALUES (${r.id}, ${id(c, `contact:${slug}`)}, ${i === 0 ? ago(c, DAY) : ahead(c, (i + 1) * DAY)},
          ${P + 'Studio brings new clients to your chair.'}, ${status !== 'draft'}, ${i === 0 && status !== 'draft' ? 'sent' : i === 2 && status === 'paused' ? 'rejected' : 'scheduled'}, ${i === 2 && status === 'paused' ? 'Claim not checked' : null})`;
    }
  }
  // Creative assets across the approval states (approval needs a named decider and checked claims).
  for (const [k, name, kind, state, camp] of [['a1', 'Hero image', 'image', 'approved', 'c1'], ['a2', 'Email copy v2', 'copy', 'in_review', 'c1'], ['a3', 'Launch video', 'video', 'draft', 'c3'], ['a4', 'Old banner', 'image', 'rejected', 'c5'], ['a5', 'Brand guide', 'brand_file', 'approved', 'c2'], ['a6', 'Retired post', 'copy', 'retired', 'c4']] as const) {
    const decided = ['approved', 'rejected', 'retired'].includes(state);
    await tx`INSERT INTO creative_assets (campaign_id, name, kind, claims_checked, approval_state, submitted_by, decided_by, decided_at, decision_note, idem_key, demo)
      VALUES (${id(c, `campaign:${camp}`)}, ${P + name}, ${kind}, ${state === 'approved' || state === 'in_review'}, ${state}, ${SRC}, ${decided ? SRC : null}, ${decided ? ago(c, 3 * DAY) : null}, ${state === 'rejected' ? 'Claims could not be evidenced' : null}, ${key('asset', k)}, true) ON CONFLICT DO NOTHING`;
  }
  // Attribution needs a method and evidence.
  for (const [k, camp, slug, outcome, method, cents, evidence, agoMs] of [
    ['t1', 'c1', 'b', 'lead', 'tracked_link', null, 'Tracked link click, demo session', 12 * DAY], ['t2', 'c1', 'b', 'signup', 'tracked_link', null, 'Signup form after tracked link', 10 * DAY],
    ['t3', 'c1', 'a', 'booking', 'promo_code', 12_000, 'Promo code DEMO10 on first booking', 8 * DAY], ['t4', 'c2', 'g', 'lead', 'utm', null, 'utm_campaign=demo-nurture', 4 * DAY], ['t5', 'c4', 'j', 'revenue', 'self_reported', 30_000, 'Salon owner reported on a call', 20 * DAY],
  ] as const)
    await tx`INSERT INTO campaign_attribution (campaign_id, contact_id, outcome, method, value_cents, evidence, occurred_at, recorded_by, idem_key)
      VALUES (${id(c, `campaign:${camp}`)}, ${id(c, `contact:${slug}`)}, ${outcome}, ${method}, ${cents}, ${P + evidence}, ${ago(c, agoMs)}, ${SRC}, ${key('attr', k)}) ON CONFLICT DO NOTHING`;
  await mkCase(c, { k: 'campaign-approval', kind: 'campaign', dept: 'growth', owner: 'gr.lead', title: 'Campaign awaiting claims check', severity: 'P3', status: 'open', createdAgo: 20 * HOUR, next: 'Check claims before approval' });
}

export async function seedSales(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, contact, title, value, stageHistory (oldest first), expectedCloseDays, lostReason, ageDays]
  type Deal = [string, string, string, number | null, string[], number | null, string | null, number];
  const deals: Deal[] = [
    ['d1', 'a', 'Harbour Cuts: 3 chairs', 36_000, ['lead', 'contacted', 'qualified', 'proposal', 'negotiation', 'won'], null, null, 50],
    ['d2', 'b', 'Northside Barbers: onboarding', 24_000, ['lead', 'contacted', 'qualified', 'proposal', 'won'], null, null, 35],
    ['d3', 'c', 'Velvet Room: pilot', 18_000, ['lead', 'contacted', 'qualified', 'proposal'], 14, null, 21],
    ['d4', 'd', 'Fade Factory: pilot', null, ['lead', 'contacted', 'qualified'], 28, null, 14],
    ['d5', 'e', 'The Clipper Co: intro', null, ['lead', 'contacted'], 40, null, 9],
    ['d6', 'i', 'Edge Studio: pilot', 12_000, ['lead', 'contacted', 'qualified', 'lost'], null, 'Chose a competitor', 45],
    ['d7', 'j', 'Beard & Co: 2 chairs', 22_000, ['lead', 'contacted', 'qualified', 'proposal', 'negotiation'], 7, null, 30],
  ];
  for (const [k, slug, title, value, hist, closeIn, lostReason, ageDays] of deals) {
    const final = hist[hist.length - 1]!;
    const closed = final === 'won' || final === 'lost';
    const [d] = await tx<{ id: string }[]>`INSERT INTO deals (contact_id, title, value_cents, stage, expected_close, lost_reason, closed_at, idem_key, created_by, created_at, updated_at)
      VALUES (${id(c, `contact:${slug}`)}, ${P + title}, ${value}, ${final}, ${closeIn != null ? day(c, closeIn) : null}, ${lostReason}, ${closed ? ago(c, 2 * DAY) : null}, ${key('deal', k)}, ${SRC}, ${ago(c, ageDays * DAY)}, ${ago(c, DAY)})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!d) continue;
    c.ids.set(`deal:${k}`, d.id);
    const step = (ageDays * DAY - 2 * DAY) / Math.max(hist.length - 1, 1);
    for (const [i, stage] of hist.entries())
      await tx`INSERT INTO deal_stage_history (deal_id, from_stage, to_stage, at, actor, note, idem_key) VALUES (${d.id}, ${i ? hist[i - 1]! : null}, ${stage}, ${ago(c, ageDays * DAY - i * step)}, ${SRC}, ${stage === 'lost' ? lostReason : null}, ${key('deal-hist', k, i)})`;
  }
  // Onboarding checklists (one live, one in progress with a blocked item).
  for (const [slug, dealK, labels, doneCount, blockedAt] of [
    ['a', 'd1', ['Sign partner terms', 'Connect payouts', 'Import services', 'Train staff', 'Go live'], 5, null], ['b', 'd2', ['Sign partner terms', 'Connect payouts', 'Import services', 'Train staff', 'Go live'], 2, 2],
  ] as const) {
    const [cl] = await tx<{ id: string }[]>`INSERT INTO onboarding_checklists (contact_id, deal_id, created_by) VALUES (${id(c, `contact:${slug}`)}, ${c.ids.get(`deal:${dealK}`) ?? null}, ${SRC}) ON CONFLICT DO NOTHING RETURNING id`;
    if (cl) for (const [i, label] of labels.entries()) {
      const done = i < doneCount;
      await tx`INSERT INTO onboarding_items (checklist_id, position, label, done, done_by, done_at, blocked_reason) VALUES (${cl.id}, ${i}, ${P + label}, ${done}, ${done ? SRC : null}, ${done ? ago(c, (10 - i) * DAY) : null}, ${blockedAt === i ? 'Waiting on salon bank details' : null})`;
    }
  }
  for (const [k, slug, kind, dir, summary, agoMs] of [
    ['i1', 'a', 'call', 'outbound', 'Discovery call, interested in three chairs', 52 * DAY], ['i2', 'b', 'email', 'inbound', 'Asked about payout timing', 20 * DAY], ['i3', 'c', 'meeting', 'outbound', 'Demo of the booking flow', 6 * DAY],
    ['i4', 'j', 'note', 'internal', 'Pricing discussion; wants a two-chair rate', 3 * DAY], ['i5', 'd', 'support', 'inbound', 'Question about availability sync', 2 * DAY],
  ] as const)
    await tx`INSERT INTO account_interactions (contact_id, kind, direction, summary, occurred_at, recorded_by, idem_key) VALUES (${id(c, `contact:${slug}`)}, ${kind}, ${dir}, ${P + summary}, ${ago(c, agoMs)}, ${SRC}, ${key('interaction', k)}) ON CONFLICT DO NOTHING`;
  await mkCase(c, { k: 'lead-followup', kind: 'lead', dept: 'sales', owner: 'sa.lead', title: 'Follow up with Velvet Room', severity: 'P3', status: 'open', createdAgo: 2 * DAY, deadlineIn: 2 * DAY, next: 'Send proposal draft for approval' });
}

export async function seedProduct(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, title, status, conclusion, sufficient, planned, [controlN, controlConv, variantN, variantConv]]
  type Exp = [string, string, string, string | null, boolean, number, [number, number, number, number] | null];
  const exps: Exp[] = [
    ['demo-checkout-copy', 'Clearer checkout button copy', 'concluded', 'conclusive_win', true, 400, [420, 63, 415, 83]],
    ['demo-onboarding-steps', 'Shorter onboarding checklist', 'running', null, false, 500, [210, 25, 205, 31]],
    ['demo-reminder-timing', 'Reminder 2h vs 24h before', 'concluded', 'inconclusive', false, 600, [250, 40, 248, 42]],
    ['demo-map-pins', 'Larger map pins', 'draft', null, false, 300, null],
  ];
  for (const [k, title, status, conclusion, sufficient, planned, r] of exps) {
    const [e] = await tx<{ id: string }[]>`INSERT INTO experiments (key, title, hypothesis, primary_metric, min_effect, planned_sample_per_variant, status, conclusion, sufficiency_met, conclusion_note, concluded_by, concluded_at, owner, started_at)
      VALUES (${k}, ${P + title}, ${P + 'A clearer variant increases conversion.'}, 'booking_conversion', 0.03, ${planned}, ${status}, ${conclusion}, ${sufficient}, ${conclusion ? 'Demo conclusion' : null},
              ${conclusion ? SRC : null}, ${conclusion ? ago(c, 5 * DAY) : null}, ${SRC}, ${status === 'draft' ? null : ago(c, 25 * DAY)}) ON CONFLICT DO NOTHING RETURNING id`;
    if (!e) continue;
    for (const [vk, name, control] of [['control', 'Control', true], ['variant', 'Variant', false]] as const) {
      const [v] = await tx<{ id: string }[]>`INSERT INTO experiment_variants (experiment_id, key, name, is_control) VALUES (${e.id}, ${vk}, ${name}, ${control}) RETURNING id`;
      if (r) await tx`INSERT INTO experiment_results (variant_id, sample_size, conversions, source, recorded_by, recorded_at, idem_key)
        VALUES (${v!.id}, ${control ? r[0] : r[2]}, ${control ? r[1] : r[3]}, 'demo-seed analytics snapshot', ${SRC}, ${ago(c, 2 * DAY)}, ${key('exp-result', k, vk)})`;
    }
  }
  // Design assets and reviews (approved needs a named approver; a decided review needs a decider).
  for (const [k, name, version, kind, status] of [['d1', 'Booking flow', 1, 'design', 'approved'], ['d2', 'Booking flow', 2, 'design', 'in_review'], ['d3', 'Salon profile spec', 1, 'spec', 'draft'], ['d4', 'Brand colours', 1, 'brand', 'approved'], ['d5', 'Old prototype', 1, 'prototype', 'retired']] as const) {
    const [a] = await tx<{ id: string }[]>`INSERT INTO design_assets (name, version, kind, status, approved_by, approved_at, created_by, created_at)
      VALUES (${P + name}, ${version}, ${kind}, ${status}, ${status === 'approved' ? SRC : null}, ${status === 'approved' ? ago(c, 6 * DAY) : null}, ${SRC}, ${ago(c, 20 * DAY)}) ON CONFLICT DO NOTHING RETURNING id`;
    if (a && (status === 'in_review' || status === 'approved'))
      await tx`INSERT INTO design_reviews (design_asset_id, requested_by, reviewer, state, decision_note, decided_by, decided_at, idem_key)
        VALUES (${a.id}, ${SRC}, 'Demo reviewer', ${status === 'approved' ? 'approved' : 'pending'}, ${status === 'approved' ? 'Looks good' : null}, ${status === 'approved' ? SRC : null}, ${status === 'approved' ? ago(c, 6 * DAY) : null}, ${key('design-review', k)})`;
  }
  await mkCase(c, { k: 'product-theme', kind: 'product', dept: 'product', owner: 'pr.lead', title: 'Feedback theme: rescheduling is hard to find', severity: 'P3', status: 'open', createdAgo: 3 * DAY, next: 'Rank against the plan' });
}

export async function seedKnowledge(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [slug, version, title, kind, status, checkedAgoDays, reviewDays, dept]
  for (const [slug, version, title, kind, status, checked, review, dept] of [
    ['demo-help-reschedule', 1, 'How to reschedule a booking', 'article', 'approved', 10, 90, 'support'], ['demo-help-reschedule', 2, 'How to reschedule a booking', 'article', 'approved', 2, 90, 'support'],
    ['demo-help-payments', 1, 'Payments and receipts', 'article', 'approved', 200, 90, 'support'], // stale: checked long ago
    ['demo-help-login', 1, 'Signing in to the app', 'article', 'approved', 30, 90, 'support'], ['demo-refund-policy', 1, 'Refund policy', 'policy', 'approved', 15, 90, 'complaints'],
    ['demo-draft-faq', 1, 'Draft: salon payout FAQ', 'article', 'draft', 1, 90, 'sales'], ['demo-old-template', 1, 'Retired reply template', 'template', 'retired', 300, 90, 'support'],
  ] as const) {
    await tx`INSERT INTO knowledge (slug, version, title, body, kind, source, status, approved_by, effective_from, checked_at, review_days)
      VALUES (${slug}, ${version}, ${P + title}, ${P + 'Demonstration article body. Not company guidance.'}, ${kind}, ${SRC}, ${status}, ${status === 'draft' ? null : SRC}, ${ago(c, (checked + 1) * DAY)}, ${ago(c, checked * DAY)}, ${review}) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO knowledge_department_tags (slug, department_id, tagged_by) VALUES (${slug}, ${dept}, ${SRC}) ON CONFLICT DO NOTHING`;
  }
  // Four weekly routing evaluations (append-only, so --remove needs the trigger lifted; see the seeder header).
  for (const [i, acc, falseEsc, missed, failed] of [[3, 0.88, 0.06, 0.04, ['c07', 'c19', 'c23', 'c31', 'c36']], [2, 0.9, 0.05, 0.03, ['c07', 'c19', 'c31', 'c36']], [1, 0.925, 0.04, 0.02, ['c19', 'c31', 'c36']], [0, 0.95, 0.03, 0.01, ['c19', 'c36']]] as const)
    await tx`INSERT INTO evaluation_runs (ran_at, trigger, dataset, dataset_digest, total, routing_accuracy, false_escalation_rate, missed_escalation_rate, failed_case_ids, run_by, idem_key)
      VALUES (${ago(c, i * 7 * DAY)}, ${i === 0 ? 'manual' : 'weekly'}, 'demo-seed routing set', ${digest({ set: 'demo-seed', i: 0 })}, 40, ${acc}, ${falseEsc}, ${missed}, ${tx.array([...failed])}, ${SRC}, ${key('eval', i)}) ON CONFLICT DO NOTHING`;
}

export async function seedExecutive(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, title, status, dept, targetDays, progress, note]
  const objs: [string, string, string, string, number | null, number | null, string][] = [
    ['o1', 'Reach 20 live salons', 'approved', 'sales', 60, 45, 'Nine live, six onboarding'], ['o2', 'Launch payouts to salons', 'approved', 'engineering', -5, 70, 'Blocked on sandbox credentials'],
    ['o3', 'Cut first-response time below one hour', 'approved', 'support', 30, 60, 'Median 55 minutes this week'], ['o4', 'Publish updated privacy policy', 'proposed', 'compliance', 45, null, ''],
    ['o5', 'Pilot cohort report', 'done', 'executive', -20, 100, 'Delivered'], ['o6', 'Open second city', 'dropped', 'growth', null, null, 'Deferred'],
  ];
  for (const [k, title, status, dept, target, progress, note] of objs) {
    const [have] = await tx<{ id: string }[]>`SELECT id FROM objectives WHERE title = ${P + title}`;
    const [o] = have ? [] : await tx<{ id: string }[]>`INSERT INTO objectives (title, detail, status, owner_dept, approved_by, target_date, progress_pct, progress_note)
      VALUES (${P + title}, ${P + 'Demonstration objective'}, ${status}, ${dept}, ${status === 'proposed' ? null : SRC}, ${target != null ? day(c, target) : null}, ${progress}, ${note}) RETURNING id`;
    c.ids.set(`objective:${k}`, (o ?? have)!.id);
  }
  for (const [k, obj, title, dueIn, status, dept] of [
    ['m1', 'o1', 'Ten live salons', 10, 'in_progress', 'sales'], ['m2', 'o1', 'Fifteen live salons', 35, 'planned', 'sales'], ['m3', 'o2', 'Payout webhook in staging', -7, 'missed', 'engineering'],
    ['m4', 'o2', 'First real payout', 20, 'planned', 'finance'], ['m5', 'o3', 'SLA policy agreed', -30, 'done', 'support'], ['m6', 'o5', 'Report delivered', -20, 'done', 'executive'],
  ] as const)
    await tx`INSERT INTO objective_milestones (objective_id, title, due_on, status, owner_dept, completed_at, created_by, idem_key)
      VALUES (${id(c, `objective:${obj}`)}, ${P + title}, ${day(c, dueIn)}, ${status}, ${dept}, ${status === 'done' ? ago(c, -dueIn * DAY) : null}, ${SRC}, ${key('milestone', k)}) ON CONFLICT DO NOTHING`;
  await tx`INSERT INTO objective_dependencies (objective_id, depends_on_objective_id, note, created_by) VALUES (${id(c, 'objective:o1')}, ${id(c, 'objective:o2')}, ${P + 'Live salons need payouts'}, ${SRC}) ON CONFLICT DO NOTHING`;
  await mkCase(c, { k: 'exec-priorities', kind: 'executive', dept: 'executive', owner: 'exec.ceo_advisor', title: 'Weekly priorities need founder review', severity: 'P3', status: 'open', createdAgo: 8 * HOUR, next: 'Review the weekly priorities' });
}
