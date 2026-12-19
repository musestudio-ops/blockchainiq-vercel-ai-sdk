/**
 * Turns Blockchain IQ sample data into a short, cited market brief.
 * Pure functions only — no network, no model calls — so the brief logic
 * is fully unit-testable and the agent narrates from verified numbers.
 */

export interface BtcSample {
  chain: string;
  title: string;
  asOf: string;
  transactions: { value: number; unit: string; basis: string };
  activeAddresses: { value: number; unit: string; basis: string };
  fees: { value: number; unit: string; basis: string };
  refreshedAt?: string;
}

export interface BtcBrief {
  asOf: string;
  headline: string;
  lines: string[];
  /** Average fee per transaction in BTC, derived from the sample. */
  avgFeePerTxBtc: number;
  /** Transactions per active address, derived from the sample. */
  txPerActiveAddress: number;
  credit: string;
  disclaimer: string;
}

export function extractBtcSample(payload: unknown): BtcSample {
  const data = (payload as { data?: unknown })?.data ?? payload;
  const s = data as Partial<BtcSample>;
  if (
    !s ||
    typeof s.asOf !== "string" ||
    typeof s.transactions?.value !== "number" ||
    typeof s.activeAddresses?.value !== "number" ||
    typeof s.fees?.value !== "number"
  ) {
    throw new Error("Payload does not look like a Blockchain IQ BTC sample");
  }
  return s as BtcSample;
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function makeBtcBrief(payload: unknown): BtcBrief {
  const s = extractBtcSample(payload);
  const tx = s.transactions.value;
  const addrs = s.activeAddresses.value;
  const fees = s.fees.value;
  const avgFeePerTxBtc = tx > 0 ? fees / tx : 0;
  const txPerActiveAddress = addrs > 0 ? tx / addrs : 0;

  const lines = [
    `Bitcoin network activity for ${s.asOf} (single UTC day):`,
    `- Transactions: ${fmtInt(tx)} (${s.transactions.basis}).`,
    `- Active addresses: ${fmtInt(addrs)} (${s.activeAddresses.basis}).`,
    `- Miner fees: ${fees.toFixed(4)} BTC (${s.fees.basis}).`,
    `- Derived: average fee per transaction ≈ ${avgFeePerTxBtc.toFixed(8)} BTC; transactions per active address ≈ ${txPerActiveAddress.toFixed(2)}.`,
  ];

  return {
    asOf: s.asOf,
    headline: `BTC on ${s.asOf}: ${fmtInt(tx)} transactions, ${fmtInt(addrs)} active addresses, ${fees.toFixed(2)} BTC in fees.`,
    lines,
    avgFeePerTxBtc,
    txPerActiveAddress,
    credit:
      "Source: AWS Public Blockchain Data (Bitcoin), aggregated by Blockchain IQ via its x402 API free sample.",
    disclaimer: "Market data and analysis, not investment advice.",
  };
}
