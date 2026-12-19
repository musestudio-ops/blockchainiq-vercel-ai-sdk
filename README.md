# Blockchain IQ × Vercel AI SDK

Vercel AI SDK tools for the [Blockchain IQ x402 API](https://www.blockchainiq.co/api/x402/v1): cited Bitcoin network briefs from free data, catalog discovery with live prices, and price-capped paid calls settled in USDC on Base via x402.

Built for the **Vercel AI SDK** slot of the Blockchain IQ Happy Holidays Build Contest. MIT licensed. No secrets in this repo — wallet keys are read from the environment at runtime only.

## What you get

| Tool | Cost | What it does |
|---|---|---|
| `biq_get_catalog` | free | Lists x402 resources with ids, paths, USD prices (optional price filter) |
| `biq_btc_brief` | free | Latest-day BTC transactions, active addresses, fees + derived averages, with source credit |
| `biq_free_dashboards` | free | Blockchain IQ's free public-data dashboards |
| `biq_call_paid_resource` | paid (capped) | Calls a paid catalog resource via x402; returns data + settlement tx hash |

Payment safety, by design:

- **Hard USD cap** (`maxUsd`, default $0.10) checked against the live catalog price *before* paying. Over-cap calls throw `PriceCapError` and never pay.
- **One payment attempt per call.** No retry loop that could double-pay.
- **Typed errors** (`PriceCapError`, `PaymentRequiredError`) returned to the model as structured payloads, so the agent explains the blocker instead of hallucinating data.
- Free tools need **no wallet at all**.

## Quick start (free, 1 minute)

```bash
npm install --legacy-peer-deps
npm run free-check
```

`free-check` calls the live free sample endpoint, prints the BTC brief, and lists the five cheapest paid resources. No keys needed.

## Paid call (the contest test path)

```bash
npm install --legacy-peer-deps
BIQ_PRIVATE_KEY=0x<your-base-wallet-key> BIQ_MAX_USD=0.10 npm run paid-call
```

This picks the cheapest paid resource in the live catalog (pass `BIQ_RESOURCE=<id>` to choose another), pays via x402, and prints the data plus the transaction hash. Your wallet needs a small USDC balance on Base — the cheapest resources cost $0.01–$0.02. If prices rise above your cap, the script stops before paying.

## Use in an agent

```ts
import { generateText, stepCountIs } from "ai";
import { openai } from "@ai-sdk/openai";
import { BlockchainIqClient, blockchainIqTools } from "blockchainiq-vercel-ai-sdk";

const client = new BlockchainIqClient({
  maxUsd: 0.1,
  privateKey: process.env.BIQ_PRIVATE_KEY, // optional; omit for free-only
});

const { text } = await generateText({
  model: openai("gpt-4o-mini"),
  tools: blockchainIqTools(client),
  stopWhen: stepCountIs(6),
  prompt: "Give me a Bitcoin network brief for the latest day, with sources.",
});
```

Runnable version: `OPENAI_API_KEY=... npm run agent` (add `BIQ_PRIVATE_KEY` to enable paid tools). Any AI SDK provider works — swap the model import.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `BIQ_PRIVATE_KEY` | paid calls only | EVM private key holding USDC on Base. Never commit this. |
| `BIQ_MAX_USD` | no (default `0.10`) | Hard cap per paid call, in USD |
| `BIQ_RESOURCE` | no | Catalog id for `npm run paid-call` (default: cheapest paid) |
| `BIQ_BASE_URL` | no | Override API base URL (testing) |
| `OPENAI_API_KEY` | agent example only | Model provider key for `examples/agent.ts` |

## Tests

```bash
npm test          # offline unit tests: price parsing, cap enforcement, 402 flow, brief math
npm run typecheck
npm run build
```

## How the paid flow works

1. `GET` the resource unpaid. Free resources return immediately.
2. On HTTP 402, decode the x402 v2 `PAYMENT-REQUIRED` header and check its Base USDC amount against `maxUsd` — abort before paying if over cap (the catalog price is checked the same way).
3. Pay with the `@x402/fetch` v2 client (`x402Client` + exact EVM scheme, `PAYMENT-SIGNATURE` header) using a viem account on Base, retry once.
4. Return the JSON body and the settlement transaction hash from the `PAYMENT-RESPONSE` header when present.

## Data & attribution

Market data is provided by Blockchain IQ (AWS Public Blockchain Data for the BTC sample). Every brief carries the source credit and Blockchain IQ's disclaimer: *market data and analysis, not investment advice.*

## License

MIT — see [LICENSE](./LICENSE).
