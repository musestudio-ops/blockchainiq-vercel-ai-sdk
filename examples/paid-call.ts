/**
 * Judge / smoke script: makes ONE paid x402 call and prints the result.
 *
 *   npm install
 *   BIQ_PRIVATE_KEY=0x... BIQ_MAX_USD=0.10 npm run paid-call
 *
 * Optional: BIQ_RESOURCE=<catalog-id> to pick a different paid resource.
 * Default: the cheapest paid resource in the live catalog.
 *
 * The wallet needs a small USDC balance on Base. The cheapest paid
 * resources cost $0.01–$0.02 at time of writing; the price cap stops
 * the script before paying if prices change.
 */
import { clientFromEnv, parsePriceUsd } from "../src/index.js";

async function main() {
  const client = clientFromEnv();
  const catalog = await client.getCatalog();

  const paid = catalog.data
    .map((r) => ({ r, usd: parsePriceUsd(r.price) }))
    .filter((x) => x.usd !== null && x.usd > 0)
    .sort((a, b) => (a.usd ?? 0) - (b.usd ?? 0));

  if (paid.length === 0) throw new Error("No paid resources found in catalog");

  const wanted = process.env.BIQ_RESOURCE;
  const pick = wanted ? paid.find((x) => x.r.id === wanted) : paid[0];
  if (!pick) {
    throw new Error(
      `BIQ_RESOURCE="${wanted}" is not a paid catalog id. Paid ids: ${paid.map((x) => x.r.id).join(", ")}`,
    );
  }

  console.log(`Calling paid resource "${pick.r.id}" (${pick.r.title}) at ${pick.r.price}...`);
  const result = await client.callPaidResource(pick.r.id);
  console.log(`Paid $${result.priceUsd.toFixed(2)} for ${result.resourceId}`);
  console.log(`Transaction hash: ${result.txHash ?? "(server did not return one in headers)"}`);
  console.log(JSON.stringify(result.data, null, 2).slice(0, 2000));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
