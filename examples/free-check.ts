/**
 * Live free-endpoint check (no wallet, no payment):
 *   npm run free-check
 * Prints the BTC brief and the cheapest paid catalog entries.
 */
import { BlockchainIqClient, makeBtcBrief, parsePriceUsd } from "../src/index.js";

async function main() {
  const client = new BlockchainIqClient();
  const brief = makeBtcBrief(await client.getBtcSample());
  console.log(brief.headline);
  for (const line of brief.lines) console.log(line);
  console.log(brief.credit);
  console.log(brief.disclaimer);

  const catalog = await client.getCatalog();
  const paid = catalog.data
    .map((r) => ({ id: r.id, price: r.price, usd: parsePriceUsd(r.price) }))
    .filter((x) => x.usd !== null && x.usd > 0)
    .sort((a, b) => (a.usd ?? 0) - (b.usd ?? 0))
    .slice(0, 5);
  console.log("\nCheapest paid resources:");
  for (const p of paid) console.log(`- ${p.id}: ${p.price}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
