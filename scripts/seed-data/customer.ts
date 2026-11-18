/** Customer-facing demo data: support (SLA, CSAT, article stats), complaints (categories, disputes) and compliance/privacy. */
import { digest } from '../../src/db.ts';
import { type Ctx, SRC, P, key, MIN, HOUR, DAY, day, ago, id, mkCase } from './tag.ts';

export async function seedSupport(c: Ctx): Promise<void> {
  const tx = c.tx;
  // Founder-set SLA policy is never overwritten: demo rows fill only severities that have none (updated_by marks them).
  for (const [sev, first, res] of [['P0', 15, 240], ['P1', 60, 480], ['P2', 240, 2880], ['P3', 480, 5760]] as const)
    await tx`INSERT INTO ticket_sla_policies (severity, first_response_minutes, resolution_minutes, updated_by) VALUES (${sev}, ${first}, ${res}, ${SRC}) ON CONFLICT DO NOTHING`;

  // [key, severity, createdAgo, firstReplyAfter (null = none), closedAfter (null = open), status, csat, topic]
  const tickets: [string, 'P0' | 'P1' | 'P2' | 'P3', number, number | null, number | null, string, number | null, string][] = [
    ['s1', 'P3', 120 * HOUR, 30 * MIN, 5 * HOUR, 'closed', 5, 'booking_reschedule'],
    ['s2', 'P2', 100 * HOUR, 2 * HOUR, 20 * HOUR, 'closed', 4, 'payment_receipt'],
    ['s3', 'P2', 90 * HOUR, 6 * HOUR, 30 * HOUR, 'closed', 2, 'app_login'],
    ['s4', 'P1', 50 * MIN, null, null, 'open', null, 'payment_failed'],
    ['s5', 'P3', 30 * HOUR, 1 * HOUR, null, 'open', null, 'profile_update'],
    ['s6', 'P2', 80 * HOUR, null, null, 'open', null, 'booking_missing'],
    ['s7', 'P0', 20 * MIN, 5 * MIN, null, 'open', null, 'checkout_down'],
    ['s8', 'P3', 40 * HOUR, 3 * HOUR, null, 'waiting_customer', null, 'receipt_copy'],
    ['s9', 'P3', 70 * HOUR, 1 * HOUR, 8 * HOUR, 'closed', 5, 'directions'],
    ['s10', 'P3', 60 * HOUR, 4 * HOUR, 15 * HOUR, 'closed', 3, 'cancellation_policy'],
  ];
  for (const [k, sev, createdAgo, replyAfter, closeAfter, status, csat, topic] of tickets) {
    const events: [number, string, string, Record<string, unknown>][] = [];
    if (replyAfter != null) events.push([createdAgo - replyAfter, 'cx.lead', 'reply', { note: 'Demo reply from approved knowledge' }]);
    const caseId = await mkCase(c, {
      k, kind: 'support', dept: 'support', owner: 'cx.lead', title: `Support: ${topic.replace(/_/g, ' ')}`, severity: sev, status, data: { topic, contact: 'Demo customer' },
      createdAgo, closedAgo: closeAfter != null ? createdAgo - closeAfter : null, deadlineIn: k === 's6' ? -12 * HOUR : null, events, next: closeAfter == null ? 'Reply to the customer' : null,
    });
    if (csat != null) await tx`INSERT INTO csat_responses (case_id, score, comment, channel, recorded_by, created_at) VALUES (${caseId}, ${csat}, ${P + 'Demo comment'}, 'manual', ${SRC}, ${ago(c, createdAgo - closeAfter! - HOUR)}) ON CONFLICT DO NOTHING`;
  }

  // Article stats for the demo help articles (seeded in the knowledge section), 14 days; helpful + unhelpful <= views.
  for (const [slug, base] of [['demo-help-reschedule', 40], ['demo-help-payments', 28], ['demo-help-login', 15]] as const)
    for (let d = 13; d >= 0; d--) {
      const views = base + ((d * 7) % 11);
      const helpful = Math.round(views * 0.7), unhelpful = Math.round(views * 0.1);
      await tx`INSERT INTO help_article_stats (slug, day, views, helpful, unhelpful, deflections) VALUES (${slug}, ${day(c, -d)}, ${views}, ${helpful}, ${unhelpful}, ${Math.round(views * 0.35)}) ON CONFLICT DO NOTHING`;
    }
}

export async function seedComplaints(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, category, severity, status, createdAgo, ackAfter (null = unacknowledged), deadlineIn, closedAgo, topic, remedy]
  const rows: [string, string, 'P1' | 'P2' | 'P3', string, number, number | null, number | null, number | null, string, string][] = [
    ['k1', 'payment', 'P2', 'investigating', 60 * HOUR, 2 * HOUR, 3 * DAY, null, 'double charge on a booking', 'refund'],
    ['k2', 'service_quality', 'P3', 'open', 40 * HOUR, null, 5 * DAY, null, 'late start at a salon', 'apology'],
    ['k3', 'safety', 'P1', 'investigating', 9 * DAY, 1 * HOUR, -2 * DAY, null, 'slip hazard reported at a salon', 'salon review'],
    ['k4', 'app_defect', 'P3', 'resolved', 12 * DAY, 4 * HOUR, null, 8 * DAY, 'booking confirmation screen error', 'fix'],
  ];
  for (const [k, category, sev, status, createdAgo, ackAfter, deadlineIn, closedAgo, topic, remedy] of rows) {
    const caseId = await mkCase(c, {
      k, kind: 'complaint', dept: 'complaints', owner: 'co.lead', title: `Complaint: ${topic}`, severity: sev, status, deadlineIn, closedAgo, createdAgo,
      data: { topic, requestedRemedy: remedy, timeline: [{ at: ago(c, createdAgo).toISOString(), event: 'Complaint received' }], recommendation: status === 'resolved' ? 'Closed with a fix' : 'Awaiting investigation' },
      next: closedAgo == null ? 'Investigate and update the customer' : null,
    });
    await tx`INSERT INTO complaint_state (case_id, acknowledged_at, acknowledged_by, category, categorised_by)
      VALUES (${caseId}, ${ackAfter != null ? ago(c, createdAgo - ackAfter) : null}, ${ackAfter != null ? SRC : null}, ${category}, ${SRC}) ON CONFLICT DO NOTHING`;
  }
  await tx`INSERT INTO complaint_disputes (dispute_ref, payment_ref, case_id, amount_cents, reason, status, evidence_due_on, source)
    VALUES ('dp_demo_001', 'ch_demo_002', ${id(c, 'case:k1')}, 5500, 'duplicate', 'needs_response', ${day(c, 5)}, 'manual') ON CONFLICT DO NOTHING`;
  await tx`INSERT INTO complaint_disputes (dispute_ref, payment_ref, case_id, amount_cents, reason, status, outcome, source)
    VALUES ('dp_demo_002', 'ch_demo_011', NULL, 8800, 'product_not_received', 'lost', 'lost', 'manual') ON CONFLICT DO NOTHING`;
}

export async function seedCompliance(c: Ctx): Promise<void> {
  const tx = c.tx;
  // Obligations: one overdue, one awaiting the founder (target of the demo legal decision), one due for review, one not applicable.
  for (const [oid, title, applic, status, deadline, review, evidence] of [
    ['DEMO-OBL-OVERDUE', 'Annual privacy policy review', 'applies', 'open', -12, 14, null],
    ['DEMO-OBL-AWAITING', 'Marketing consent wording for the salon campaign', 'applies', 'awaiting_founder', 20, 30, 'Draft wording prepared; needs founder confirmation'],
    ['DEMO-OBL-REVIEW', 'Terms of service change review', 'applies', 'open', null, 6, 'Reviewed by a lawyer last quarter'],
    ['DEMO-OBL-NA', 'Foreign-currency payments disclosure', 'does_not_apply', 'open', null, 90, 'AUD only'],
  ] as const)
    await tx`INSERT INTO obligations (id, title, applicability, responsible, deadline, evidence, next_review, status, studio_ref)
      VALUES (${oid}, ${P + title}, ${applic}, 'Lawyer', ${deadline != null ? day(c, deadline) : null}, ${evidence}, ${day(c, review)}, ${status}, 'demo-seed') ON CONFLICT DO NOTHING`;

  // Reviews prepared by a role, decided only by a named human. Decisions are append-only (see --remove).
  const reviews: [string, string, string, string, boolean, ['confirmed' | 'declined' | 'needs_more', string] | null][] = [
    ['r1', 'obligation', 'DEMO-OBL-REVIEW', 'Terms of service change review', false, ['confirmed', 'Reviewed; no change needed this quarter.']],
    ['r2', 'document', 'demo.privacy-policy', 'Privacy policy v2 wording', true, ['needs_more', 'Add the retention period for walk-in data.']],
    ['r3', 'source_change', 'demo-source-acma', 'Regulator guidance changed', true, null],
  ];
  for (const [k, kind, ref, title, byAi, decision] of reviews) {
    const [r] = await tx<{ id: string }[]>`INSERT INTO compliance_reviews (subject_kind, subject_ref, title, prepared_by, prepared_by_ai, summary, idem_key)
      VALUES (${kind}, ${ref}, ${P + title}, ${byAi ? 'lc.drafter' : SRC}, ${byAi}, ${P + 'Prepared summary for the reviewer'}, ${key('review', k)}) ON CONFLICT DO NOTHING RETURNING id`;
    if (r && decision) await tx`INSERT INTO compliance_review_decisions (review_id, decision, decided_by, decided_role, note, at, idem_key) VALUES (${r.id}, ${decision[0]}, ${SRC}, 'founder', ${decision[1]}, ${ago(c, 2 * DAY)}, ${key('review-decision', k)})`;
  }

  // Document register: access classes, versions (append-only).
  for (const [ref, title, access, versions] of [['demo.privacy-policy', 'Privacy policy', 'public', 2], ['demo.partner-terms', 'Partner terms', 'legal_only', 3], ['demo.incident-response', 'Incident response plan', 'founder_only', 1]] as const) {
    const [d] = await tx<{ id: string }[]>`INSERT INTO document_register (ref, title, owner, access_class, current_version, created_by) VALUES (${ref}, ${P + title}, 'Lawyer', ${access}, ${versions}, ${SRC}) ON CONFLICT DO NOTHING RETURNING id`;
    if (d) for (let v = 1; v <= versions; v++)
      await tx`INSERT INTO document_versions (document_id, version, location, sha256, change_note, changed_by, created_at) VALUES (${d.id}, ${v}, ${`demo-seed://docs/${ref}/v${v}`}, ${digest({ ref, v })}, ${v === 1 ? 'First version' : `Revision ${v}`}, ${SRC}, ${ago(c, (versions - v + 1) * 30 * DAY)})`;
  }

  // A restricted, founder-only privacy case with its append-only log.
  const pc = await mkCase(c, { k: 'privacy-access', kind: 'compliance', dept: 'compliance', owner: 'lc.privacy', title: 'Privacy access request (restricted)', severity: 'P2', sensitivity: 'restricted', status: 'open', deadlineIn: 8 * DAY, createdAgo: 6 * DAY, next: 'Prepare the disclosure bundle' });
  for (const [k, kind, note, agoMs] of [['open', 'opened', 'Request received', 6 * DAY], ['ident', 'identity_verified', 'Identity checked against the account', 5 * DAY], ['ext', 'deadline_extended', 'Extended by 10 days: complex request', 2 * DAY]] as const)
    await tx`INSERT INTO privacy_case_log (case_id, at, actor, kind, note, idem_key) VALUES (${pc}, ${ago(c, agoMs)}, ${SRC}, ${kind}, ${P + note}, ${key('privacy-log', k)}) ON CONFLICT DO NOTHING`;
  await mkCase(c, { k: 'compliance-source', kind: 'compliance', dept: 'compliance', owner: 'lc.lead', title: 'Source change: consumer guidance updated', severity: 'P3', status: 'open', createdAgo: 2 * DAY, next: 'Assess applicability' });
}
