/**
 * Vercel AI SDK tools for the Blockchain IQ x402 API.
 *
 * Usage:
 *   import { generateText } from "ai";
 *   import { BlockchainIqClient, blockchainIqTools } from "blockchainiq-vercel-ai-sdk";
 *
 *   const client = new BlockchainIqClient({ maxUsd: 0.1, privateKey: process.env.BIQ_PRIVATE_KEY });
 *   const { text } = await generateText({
 *     model,
 *     tools: blockchainIqTools(client),
 *     prompt: "Give me today's Bitcoin network brief with sources.",
 *   });
 *
 * Free tools work with no wallet. The paid tool enforces the client's
 * USD price cap and surfaces typed errors the model can explain.
 */

import { tool } from "ai";
import { z } from "zod";
import { BlockchainIqClient, PaymentRequiredError, PriceCapError } from "./client.js";
import { makeBtcBrief } from "./brief.js";

function errorPayload(err: unknown): Record<string, unknown> {
  if (err instanceof PriceCapError) {
    return {
      error: "price_cap_exceeded",
      message: err.message,
      resourceId: err.resourceId,
      priceUsd: err.priceUsd,
      maxUsd: err.maxUsd,
      hint: "Tell the user the price and the cap. Do not retry unless the user raises the cap.",
    };
  }
  if (err instanceof PaymentRequiredError) {
    return {
      error: "payment_required",
      message: err.message,
      resourceId: err.resourceId,
      priceUsd: err.priceUsd,
      hint: "Tell the user a funded Base USDC wallet (BIQ_PRIVATE_KEY) is needed for paid resources. Free tools still work.",
    };
  }
  return {
    error: "request_failed",
    message: err instanceof Error ? err.message : String(err),
  };
}

export function blockchainIqTools(client: BlockchainIqClient) {
  return {
    biq_get_catalog: tool({
      description:
        "List Blockchain IQ x402 resources with ids, paths and USD prices. Free. Call this first to discover what paid data exists and what it costs.",
      inputSchema: z.object({
        maxPriceUsd: z
          .number()
          .optional()
          .describe("Only return resources priced at or below this USD amount."),
      }),
      execute: async ({ maxPriceUsd }) => {
        try {
          const catalog = await client.getCatalog();
          const rows = catalog.data
            .map((r) => ({
              id: r.id,
              title: r.title,
              price: r.price,
              path: r.path,
              description: r.description,
            }))
            .filter((r) => {
              if (maxPriceUsd === undefined) return true;
              const n = Number(r.price.replace(/[^0-9.]/g, ""));
              return r.price.toLowerCase() === "free" || n <= maxPriceUsd;
            });
          return { count: rows.length, resources: rows, disclaimer: catalog.disclaimer };
        } catch (err) {
          return errorPayload(err);
        }
      },
    }),

    biq_btc_brief: tool({
      description:
        "Get a cited Bitcoin network brief (transactions, active addresses, fees for the latest day) from Blockchain IQ's free sample. Free, no wallet needed. Use for BTC network-activity questions.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const sample = await client.getBtcSample();
          return makeBtcBrief(sample);
        } catch (err) {
          return errorPayload(err);
        }
      },
    }),

    biq_free_dashboards: tool({
      description:
        "List Blockchain IQ's free analytics dashboards (public-data panels). Free, no wallet needed.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return (await client.getFreeDashboards()) as Record<string, unknown>;
        } catch (err) {
          return errorPayload(err);
        }
      },
    }),

    biq_call_paid_resource: tool({
      description:
        "Call a paid Blockchain IQ x402 resource by catalog id. Pays in USDC on Base via x402, subject to a hard USD price cap. Use biq_get_catalog first to pick an id and check its price. Returns the data plus the settlement transaction hash when available.",
      inputSchema: z.object({
        resourceId: z.string().describe("Catalog resource id, e.g. from biq_get_catalog."),
        params: z
          .record(z.string(), z.string())
          .optional()
          .describe("Optional query parameters for the resource."),
      }),
      execute: async ({ resourceId, params }) => {
        try {
          const result = await client.callPaidResource(resourceId, params ?? {});
          return {
            resourceId: result.resourceId,
            priceUsd: result.priceUsd,
            txHash: result.txHash,
            data: result.data as Record<string, unknown>,
          };
        } catch (err) {
          return errorPayload(err);
        }
      },
    }),
  };
}
