/**
 * Plain-English meanings of the words Logbog uses, for readers who have never
 * run AI operations. Shown on /about under "Words used"; the ids are anchors
 * (/about#use-case) that other pages may link to, so they stay stable.
 */
export interface GlossaryEntry {
  /** Anchor on /about, e.g. /about#use-case. */
  id: string;
  term: string;
  meaning: string;
}

export const GLOSSARY: GlossaryEntry[] = [
  {
    id: "use-case",
    term: "Use case",
    meaning: "One job AI does for the business, such as answering support tickets. Cost, value and approvals are tracked per use case.",
  },
  {
    id: "agent",
    term: "Agent",
    meaning: "The AI software that does the job, such as a chatbot or an automated flow. A use case can have several.",
  },
  {
    id: "stage",
    term: "Stage",
    meaning: "How far a use case has come: intake, pilot, controlled production, scale, or retired.",
  },
  {
    id: "gate",
    term: "Approval step (gate)",
    meaning: "The sign-off needed to move to the next stage. It records the checks, who decided, when and why.",
  },
  {
    id: "claimed-measured",
    term: "Claimed and measured hours",
    meaning: "Claimed: the hours a month a project promised to save. Measured: the hours it actually saved.",
  },
  {
    id: "evaluation",
    term: "Evaluation",
    meaning: "A test score for an agent, such as the share of answers a reviewer marked correct.",
  },
  {
    id: "billing-key",
    term: "Billing key",
    meaning: "What a vendor's bill names as the source of a cost: an API key, a workspace, a project or a pool of licences.",
  },
  {
    id: "attribution",
    term: "Linked (attributed)",
    meaning: "A billing key tied to the use case it pays for. Cost not tied to one shows as “not attributed”.",
  },
  {
    id: "cost-center",
    term: "Cost center",
    meaning: "Who pays for a billing key: a department, the company, or a client.",
  },
  {
    id: "metadata-only",
    term: "Metadata only",
    meaning: "Logbog keeps amounts, names, hours, scores and decisions. Never prompts, documents or customer content.",
  },
];
