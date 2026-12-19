import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BlockchainIqClient,
  PaymentRequiredError,
  PriceCapError,
  parsePriceUsd,
  extractTxHash,
  paymentRequiredAmountUsd,
} from "../src/client.js";
import { makeBtcBrief } from "../src/brief.js";

const CATALOG = {
  source: "Blockchain IQ",
  disclaimer: "Market data and analysis, not investment advice.",
  priceClasses: { P3: "$0.01", P8: "$0.50" },
  data: [
    { id: "catalog", method: "GET", path: "/api/x402/v1", priceClass: "free", price: "free", title: "Catalog", description: "list" },
    { id: "cheap", method: "GET", path: "/api/x402/v1/cheap", priceClass: "P3", price: "$0.01", title: "Cheap", description: "cheap paid" },
    { id: "pricey", method: "GET", path: "/api/x402/v1/pricey", priceClass: "P8", price: "$0.50", title: "Pricey", description: "pricey paid" },
  ],
};

const SAMPLE = {
  data: {
    chain: "btc",
    title: "Bitcoin Network",
    asOf: "2026-12-17",
    transactions: { value: 462200, unit: "count", basis: "total for the UTC day" },
    activeAddresses: { value: 754159, unit: "count", basis: "distinct addresses" },
    fees: { value: 3.39425563, unit: "BTC", basis: "total for the UTC day" },
  },
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("parsePriceUsd handles free and dollar strings", () => {
  assert.equal(parsePriceUsd("free"), 0);
  assert.equal(parsePriceUsd("$0.01"), 0.01);
  assert.equal(parsePriceUsd("$2.00"), 2);
  assert.equal(parsePriceUsd("n/a"), null);
});

test("makeBtcBrief derives averages and keeps credit + disclaimer", () => {
  const brief = makeBtcBrief(SAMPLE);
  assert.equal(brief.asOf, "2026-12-17");
  assert.ok(Math.abs(brief.avgFeePerTxBtc - 3.39425563 / 462200) < 1e-12);
  assert.ok(Math.abs(brief.txPerActiveAddress - 462200 / 754159) < 1e-12);
  assert.match(brief.headline, /462,200/);
  assert.match(brief.credit, /Blockchain IQ/);
  assert.match(brief.disclaimer, /not investment advice/i);
});

test("extractTxHash reads settlement headers", () => {
  const h = new Headers();
  h.set("payment-response", JSON.stringify({ transaction: "0xabc123" }));
  assert.equal(extractTxHash(h), "0xabc123");
  const h2 = new Headers();
  h2.set("x-payment-tx", "0xdeadbeef");
  assert.equal(extractTxHash(h2), "0xdeadbeef");
  assert.equal(extractTxHash(new Headers()), null);
});

test("price cap blocks payment before any paid fetch", async () => {
  let paidFetchCalled = false;
  const fetchFn = (async (url: string) => {
    if (url.endsWith("/api/x402/v1")) return jsonResponse(CATALOG);
    return jsonResponse({}, 402, { "payment-required": "test" });
  }) as typeof fetch;
  const client = new BlockchainIqClient({
    maxUsd: 0.1,
    privateKey: "0x" + "11".repeat(32),
    fetchFn,
    paidFetchFactory: async () => {
      paidFetchCalled = true;
      return fetchFn;
    },
  });
  await assert.rejects(client.callPaidResource("pricey"), PriceCapError);
  assert.equal(paidFetchCalled, false);
});

test("missing wallet surfaces PaymentRequiredError with price", async () => {
  const fetchFn = (async (url: string) => {
    if (url.endsWith("/api/x402/v1")) return jsonResponse(CATALOG);
    return jsonResponse({}, 402, { "payment-required": "test-header" });
  }) as typeof fetch;
  const client = new BlockchainIqClient({ maxUsd: 0.1, fetchFn });
  await assert.rejects(client.callPaidResource("cheap"), (err: unknown) => {
    assert.ok(err instanceof PaymentRequiredError);
    assert.equal(err.priceUsd, 0.01);
    assert.equal(err.paymentRequiredHeader, "test-header");
    return true;
  });
});

test("402 then paid retry returns data and tx hash", async () => {
  const fetchFn = (async (url: string) => {
    if (url.endsWith("/api/x402/v1")) return jsonResponse(CATALOG);
    return jsonResponse({}, 402, { "payment-required": "test" });
  }) as typeof fetch;
  const paidFetch = (async () =>
    jsonResponse(
      { ok: true, value: 42 },
      200,
      { "payment-response": JSON.stringify({ transaction: "0xfeed42" }) },
    )) as typeof fetch;
  const client = new BlockchainIqClient({
    maxUsd: 0.1,
    privateKey: "0x" + "22".repeat(32),
    fetchFn,
    paidFetchFactory: async () => paidFetch,
  });
  const result = await client.callPaidResource("cheap");
  assert.equal(result.priceUsd, 0.01);
  assert.equal(result.txHash, "0xfeed42");
  assert.deepEqual(result.data, { ok: true, value: 42 });
});

test("paymentRequiredAmountUsd decodes x402 v2 headers", () => {
  const header = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepts: [
        { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x8335", payTo: "0x617d" },
      ],
    }),
  ).toString("base64");
  assert.equal(paymentRequiredAmountUsd(header), 0.01);
  assert.equal(paymentRequiredAmountUsd(null), null);
  assert.equal(paymentRequiredAmountUsd("not-base64-json!!"), null);
});

test("x402 v2 paid flow signs PAYMENT-SIGNATURE and returns tx hash", async () => {
  // Hardhat's public test account #0 — test vector only, never funded.
  const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const required = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      error: "Payment required",
      resource: { url: "https://www.blockchainiq.co/api/x402/v1/cheap", mimeType: "application/json" },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "10000",
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          payTo: "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e",
          maxTimeoutSeconds: 300,
          extra: { name: "USD Coin", version: "2" },
        },
      ],
    }),
  ).toString("base64");

  let sawPaymentSignature = false;
  const fetchFn = (async (input: string | Request, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input.url;
    if (u.endsWith("/api/x402/v1")) return jsonResponse(CATALOG);
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    if (input instanceof Request) input.headers.forEach((v, k) => headers.set(k, v));
    const sig = headers.get("payment-signature") ?? headers.get("x-payment");
    if (!sig) {
      return jsonResponse({ error: "Payment required" }, 402, { "payment-required": required });
    }
    sawPaymentSignature = true;
    const payload = JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as {
      x402Version?: number;
      accepted?: { amount?: string; network?: string };
    };
    assert.equal(payload.x402Version, 2);
    assert.equal(payload.accepted?.amount, "10000");
    assert.equal(payload.accepted?.network, "eip155:8453");
    const settlement = Buffer.from(
      JSON.stringify({ success: true, transaction: "0xv2txhash", network: "eip155:8453" }),
    ).toString("base64");
    return jsonResponse({ ok: true, via: "v2" }, 200, { "payment-response": settlement });
  }) as typeof fetch;

  const client = new BlockchainIqClient({ maxUsd: 0.1, privateKey: TEST_KEY, fetchFn });
  const result = await client.callPaidResource("cheap");
  assert.equal(sawPaymentSignature, true);
  assert.equal(result.priceUsd, 0.01);
  assert.equal(result.txHash, "0xv2txhash");
  assert.deepEqual(result.data, { ok: true, via: "v2" });
});

test("free sample works without a wallet", async () => {
  const fetchFn = (async () => jsonResponse(SAMPLE)) as typeof fetch;
  const client = new BlockchainIqClient({ fetchFn });
  const sample = await client.getBtcSample();
  assert.deepEqual(sample, SAMPLE);
});
