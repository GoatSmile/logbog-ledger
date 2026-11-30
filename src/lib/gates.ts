/**
 * Stage gates: a use case moves intake → pilot → controlled production →
 * scale (or to retired from anywhere) only through a recorded decision.
 *
 * Each gate has two kinds of evidence:
 *   checks        computed from the ledger (an agent is linked, an evaluation
 *                 exists, personal data is declared…). Approval needs all ok.
 *   attestations  what the approver states and the ledger cannot know (DPIA
 *                 reference, where a human stays in the loop). Required ones
 *                 must be filled to approve.
 *
 * Approval authority: a tenant owner who is not the use case's owner. A sole
 * owner may approve their own use case; the decision records that it was
 * self-approved. The stage is claimed with a compare-and-set update, so two
 * decisions on the same gate cannot both apply.
 */
import type { Sql, TenantContext } from "./db";
import { ForbiddenError, NotFoundError } from "./ledger";
import type { Stage } from "./schemas";

export const NEXT_STAGE: Partial<Record<Stage, Stage>> = {
  intake: "pilot",
  pilot: "controlled_production",
  controlled_production: "scale",
};

export interface Check {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface Attestation {
  id: string;
  label: string;
  hint: string;
  required: boolean;
}

export interface GateView {
  from: Stage;
  to: Stage;
  checks: Check[];
  attestations: Attestation[];
}

interface Facts {
  stage: Stage;
  ownerPersonId: string;
  dataClasses: string[];
  systemsTouched: string[];
  claimedHours: number | null;
  claimedNote: string;
  agentCount: number;
  evaluationCount: number;
  recentEvaluationCount: number;
  costMonths: number;
  monthsInStage: number;
  measuredMonths: number;
}

async function facts(sql: Sql, useCaseId: string, now: Date): Promise<Facts> {
  const [f] = await sql.query<Facts>(
    `select u.stage, u.owner_person_id as "ownerPersonId", u.data_classes as "dataClasses",
            u.systems_touched as "systemsTouched",
            u.claimed_hours_per_month::float8 as "claimedHours", u.claimed_benefit_note as "claimedNote",
            (select count(*)::int from logbog.agents a where a.use_case_id = u.id) as "agentCount",
            (select count(*)::int from logbog.evaluations e join logbog.agents a on a.id = e.agent_id
              where a.use_case_id = u.id) as "evaluationCount",
            (select count(*)::int from logbog.evaluations e join logbog.agents a on a.id = e.agent_id
              where a.use_case_id = u.id and e.run_at >= $2::timestamptz - interval '90 days') as "recentEvaluationCount",
            (select count(distinct cl.month)::int from logbog.cost_lines cl left join logbog.agents a on a.id = cl.agent_id
              where cl.use_case_id = u.id or a.use_case_id = u.id) as "costMonths",
            coalesce((select (extract(year from age($2::timestamptz, max(g.decided_at))) * 12
                              + extract(month from age($2::timestamptz, max(g.decided_at))))::int
                        from logbog.gate_decisions g
                       where g.use_case_id = u.id and g.decision = 'approved' and g.to_stage = u.stage), 0) as "monthsInStage",
            (select count(*)::int from logbog.value_measurements v where v.use_case_id = u.id) as "measuredMonths"
       from logbog.use_cases u where u.id = $1`,
    [useCaseId, now.toISOString()],
  );
  if (!f) throw new NotFoundError(`No use case ${useCaseId}`);
  return f;
}

const PERSONAL = ["personal", "special_category"];

function evaluate(f: Facts, to: Stage): Omit<GateView, "from" | "to"> {
  const personal = f.dataClasses.some((c) => PERSONAL.includes(c));
  const special = f.dataClasses.includes("special_category");
  const checks: Check[] = [];
  const attestations: Attestation[] = [];
  const check = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, ok, detail });

  if (to === "retired") {
    attestations.push({ id: "reason", label: "Why it is retired", hint: "Replaced, failed its evaluation, no longer needed…", required: true });
    return { checks, attestations };
  }

  if (to === "pilot") {
    check("claim", "Benefit claimed at intake", f.claimedHours !== null || f.claimedNote.trim() !== "",
      f.claimedHours !== null ? `${f.claimedHours} h/month` : f.claimedNote || "No claimed benefit");
    check("data", "Data classes declared", f.dataClasses.length > 0, f.dataClasses.join(", ") || "None declared");
    check("systems", "Systems touched listed", f.systemsTouched.length > 0, f.systemsTouched.join(", ") || "None listed");
    attestations.push({ id: "success", label: "What the pilot must show to pass", hint: "e.g. 80% of invoices matched without correction", required: true });
  }

  if (to === "controlled_production") {
    check("agent", "At least one agent linked", f.agentCount > 0, `${f.agentCount} linked`);
    check("evaluation", "An evaluation recorded", f.evaluationCount > 0, `${f.evaluationCount} recorded`);
    check("cost", "Cost attributed in at least one month", f.costMonths > 0, `${f.costMonths} month(s)`);
    attestations.push({ id: "hitl", label: "Where a human stays in the loop", hint: "Which outputs a person checks before they take effect", required: true });
    attestations.push({ id: "dpia", label: "DPIA reference", hint: "Document id or link", required: personal });
    if (special) attestations.push({ id: "art9", label: "GDPR art. 9 legal basis", hint: "Which condition of art. 9(2) applies", required: true });
    attestations.push({ id: "rollback", label: "How it is switched off", hint: "Who can stop it and how", required: true });
  }

  if (to === "scale") {
    check("evaluation", "An evaluation in the last 90 days", f.recentEvaluationCount > 0, `${f.recentEvaluationCount} in 90 days`);
    check("measured", "Benefit measured in at least one month", f.measuredMonths > 0, `${f.measuredMonths} month(s) measured`);
    check("time", "At least one month in controlled production", f.monthsInStage >= 1, `${f.monthsInStage} month(s)`);
    attestations.push({ id: "capacity", label: "Who runs and supports it at scale", hint: "Team, on-call, budget owner", required: true });
  }
  return { checks, attestations };
}

/** Gates open to a use case now: the next stage, plus retire unless already retired. */
export async function gatesFor(sql: Sql, useCaseId: string, now: Date = new Date()): Promise<GateView[]> {
  const f = await facts(sql, useCaseId, now);
  const targets: Stage[] = [];
  const next = NEXT_STAGE[f.stage];
  if (next) targets.push(next);
  if (f.stage !== "retired") targets.push("retired");
  return targets.map((to) => ({ from: f.stage, to, ...evaluate(f, to) }));
}

export interface DecisionInput {
  useCaseId: string;
  to: Stage;
  decision: "approved" | "rejected";
  attestations: Record<string, string>;
  note: string;
}

export async function decideGate(sql: Sql, ctx: TenantContext, input: DecisionInput, now: Date = new Date()): Promise<void> {
  if (ctx.role !== "owner") throw new ForbiddenError("Only a tenant owner can decide a gate");
  const f = await facts(sql, input.useCaseId, now);
  const allowed = input.to === "retired" ? f.stage !== "retired" : NEXT_STAGE[f.stage] === input.to;
  if (!allowed) throw new Error(`A use case at ${f.stage} cannot go to ${input.to}`);

  const selfApproved = f.ownerPersonId === ctx.personId;
  if (selfApproved) {
    const [{ owners }] = await sql.query<{ owners: number }>(
      "select count(*)::int as owners from logbog.members where role = 'owner'",
    );
    if (owners > 1) throw new ForbiddenError("Another owner must decide: you own this use case");
  }

  const { checks, attestations } = evaluate(f, input.to);
  const given = Object.fromEntries(
    attestations.map((a) => [a.id, (input.attestations[a.id] ?? "").trim().slice(0, 2000)]),
  );
  if (input.decision === "approved") {
    const failing = checks.filter((c) => !c.ok).map((c) => c.label);
    if (failing.length) throw new Error(`Cannot approve: ${failing.join("; ")}`);
    const missing = attestations.filter((a) => a.required && !given[a.id]).map((a) => a.label);
    if (missing.length) throw new Error(`Cannot approve without: ${missing.join("; ")}`);
  } else if (!input.note.trim()) {
    throw new Error("Say why the gate is rejected");
  }

  if (input.decision === "approved") {
    const claimed = await sql.query(
      "update logbog.use_cases set stage = $2 where id = $1 and stage = $3 returning id",
      [input.useCaseId, input.to, f.stage],
    );
    if (claimed.length === 0) throw new Error("The stage changed while you were deciding; reload and try again");
  }
  await sql.query(
    `insert into logbog.gate_decisions
       (tenant_id, use_case_id, from_stage, to_stage, decision, approver_person_id, evidence, note, decided_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      ctx.tenantId,
      input.useCaseId,
      f.stage,
      input.to,
      input.decision,
      ctx.personId,
      JSON.stringify({ checks, attestations: given, selfApproved }),
      input.note.trim().slice(0, 2000),
      now.toISOString(),
    ],
  );
}

export interface DecisionRow {
  id: string;
  from: Stage;
  to: Stage;
  decision: "approved" | "rejected";
  approver: string;
  decidedAt: string;
  note: string;
  selfApproved: boolean;
  attestations: Record<string, string>;
}

export async function listDecisions(sql: Sql, useCaseId: string): Promise<DecisionRow[]> {
  return sql.query<DecisionRow>(
    `select g.id, g.from_stage as "from", g.to_stage as "to", g.decision, p.display_name as approver,
            to_char(g.decided_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as "decidedAt", g.note,
            coalesce((g.evidence->>'selfApproved')::boolean, false) as "selfApproved",
            coalesce(g.evidence->'attestations', '{}'::jsonb) as attestations
       from logbog.gate_decisions g join logbog.people p on p.id = g.approver_person_id
      where g.use_case_id = $1
      order by g.decided_at desc`,
    [useCaseId],
  );
}
