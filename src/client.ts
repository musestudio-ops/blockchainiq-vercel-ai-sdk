/**
 * Blockchain IQ x402 client.
 *
 * Free resources (catalog, sample, free dashboards) need no wallet.
 * Paid resources use the x402 flow: request -> HTTP 402 with a
 * PAYMENT-REQUIRED header -> pay with an x402 client -> retry.
 *
 * Payment safety:
 * - A hard USD price cap (`maxUsd`) is checked against the catalog price
 *   BEFORE any payment is attempted. Over-cap calls throw, never pay.
 * - No private key is read from the repo. The key comes only from the
 *   caller's environment (BIQ_PRIVATE_KEY) at runtime.
 * - Payment is attempted at most once per call; there is no retry loop
 *   that could double-pay.
 */

export const DEFAULT_BASE_URL = "https://www.blockchainiq.co";

export interface CatalogResource {
  id: string;
  method: string;
  path: string;
  priceClass: string;
  price: string;
  title: string;
  description: string;
  returns?: string;
  parameters?: unknown;
}

export interface Catalog {
  source: string;
  disclaimer?: string;
  terms?: string;
  priceClasses?: Record<string, string>;
  data: CatalogResource[];
}

export class PaymentRequiredError extends Error {
  readonly resourceId: string;
  readonly priceUsd: number | null;
  readonly paymentRequiredHeader: string | null;
  constructor(resourceId: string, priceUsd: number | null, header: string | null, message: string) {
    super(message);
    this.name = "PaymentRequiredError";
    this.resourceId = resourceId;
    this.priceUsd = priceUsd;
    this.paymentRequiredHeader = header;
  }
}

export class PriceCapError extends Error {
  readonly resourceId: string;
  readonly priceUsd: number;
  readonly maxUsd: number;
  constructor(resourceId: string, priceUsd: number, maxUsd: number) {
    super(
      `Refusing to pay $${priceUsd.toFixed(2)} for "${resourceId}": exceeds the configured cap of $${maxUsd.toFixed(2)}. Raise BIQ_MAX_USD deliberately if you want this call.`,
    );
    this.name = "PriceCapError";
    this.resourceId = resourceId;
    this.priceUsd = priceUsd;
    this.maxUsd = maxUsd;
  }
}

/** Parse a catalog price string like "$0.02" or "free" into USD. */
export function parsePriceUsd(price: string): number | null {
  if (!price || price.toLowerCase() === "free") return 0;
  const m = price.replace(/,/g, "").match(/\$?\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

export interface ClientOptions {
  baseUrl?: string;
  /** Hard cap in USD for any single paid call. Default 0.10. */
  maxUsd?: number;
  /** EVM private key (Base USDC). Omit for free-only use. */
  privateKey?: string;
  /** Injectable fetch for tests. Defaults to global fetch. */
  fetchFn?: typeof fetch;
  /** Injectable paid-fetch factory for tests. */
  paidFetchFactory?: (privateKey: string) => Promise<typeof fetch>;
}

export interface PaidCallResult {
  resourceId: string;
  priceUsd: number;
  /** Settlement transaction hash when the server returns one. */
  txHash: string | null;
  data: unknown;
}

export class BlockchainIqClient {
  readonly baseUrl: string;
  readonly maxUsd: number;
  private readonly privateKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly paidFetchFactory?: ClientOptions["paidFetchFactory"];
  private catalogCache: Catalog | null = null;

  constructor(opts: ClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.maxUsd = opts.maxUsd ?? 0.1;
    this.privateKey = opts.privateKey;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.paidFetchFactory = opts.paidFetchFactory;
  }

  private async getJson(path: string): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`GET ${path} failed with HTTP ${res.status}`);
    }
    return res.json();
  }

  /** The live resource catalog (free). Cached per client instance. */
  async getCatalog(forceRefresh = false): Promise<Catalog> {
    if (this.catalogCache && !forceRefresh) return this.catalogCache;
    const raw = (await this.getJson("/api/x402/v1")) as Catalog;
    if (!raw || !Array.isArray(raw.data)) {
      throw new Error("Catalog response did not contain a data array");
    }
    this.catalogCache = raw;
    return raw;
  }

  async findResource(resourceId: string): Promise<CatalogResource> {
    const catalog = await this.getCatalog();
    const found = catalog.data.find((r) => r.id === resourceId);
    if (!found) {
      const ids = catalog.data.map((r) => r.id).join(", ");
      throw new Error(`Unknown resource "${resourceId}". Known ids: ${ids}`);
    }
    return found;
  }

  /** Free Bitcoin network sample — no wallet needed. */
  async getBtcSample(): Promise<unknown> {
    return this.getJson("/api/x402/v1/sample");
  }

  /** Free dashboards list — no wallet needed. */
  async getFreeDashboards(): Promise<unknown> {
    return this.getJson("/api/x402/v1/free/dashboards");
  }

  private async makePaidFetch(): Promise<typeof fetch> {
    if (!this.privateKey) {
      throw new PaymentRequiredError(
        "unknown",
        null,
        null,
        "Paid call needs a wallet: set BIQ_PRIVATE_KEY to an EVM key holding USDC on Base (see README). Free tools work without it.",
      );
    }
    if (this.paidFetchFactory) return this.paidFetchFactory(this.privateKey);
    // Lazy imports keep free-only installs light and avoid loading
    // wallet code unless a paid call is actually made.
    // Blockchain IQ speaks x402 v2 (PAYMENT-REQUIRED / PAYMENT-SIGNATURE
    // headers), so this uses the @x402 v2 client with the exact EVM scheme.
    const [{ wrapFetchWithPayment, x402Client }, { registerExactEvmScheme }, { privateKeyToAccount }] =
      await Promise.all([
        import("@x402/fetch"),
        import("@x402/evm/exact/client"),
        import("viem/accounts"),
      ]);
    const key = this.privateKey.startsWith("0x") ? this.privateKey : `0x${this.privateKey}`;
    const account = privateKeyToAccount(key as `0x${string}`);
    const x402 = new x402Client();
    registerExactEvmScheme(x402, { signer: account, networks: ["eip155:8453"] });
    return wrapFetchWithPayment(this.fetchFn, x402) as typeof fetch;
  }

  /**
   * Call a paid catalog resource by id.
   * Throws PriceCapError before paying if the catalog price exceeds maxUsd.
   * Throws PaymentRequiredError if no wallet is configured.
   */
  async callPaidResource(
    resourceId: string,
    params: Record<string, string> = {},
  ): Promise<PaidCallResult> {
    const resource = await this.findResource(resourceId);
    const priceUsd = parsePriceUsd(resource.price);
    if (priceUsd === null) {
      throw new Error(`Could not parse price "${resource.price}" for resource "${resourceId}"`);
    }
    if (priceUsd > this.maxUsd) {
      throw new PriceCapError(resourceId, priceUsd, this.maxUsd);
    }

    const qs = new URLSearchParams(params).toString();
    const url = `${this.baseUrl}${resource.path}${qs ? `?${qs}` : ""}`;

    // First try unpaid: free resources and mispriced entries return here.
    // A 402 tells us payment is genuinely required.
    const probe = await this.fetchFn(url, { headers: { accept: "application/json" } });
    if (probe.ok) {
      return { resourceId, priceUsd, txHash: null, data: await probe.json() };
    }
    if (probe.status !== 402) {
      throw new Error(`GET ${resource.path} failed with HTTP ${probe.status}`);
    }
    const requiredHeader =
      probe.headers.get("payment-required") ?? probe.headers.get("x-payment-required");

    // Defense in depth: verify the server's own PAYMENT-REQUIRED amount
    // against the cap too, in case catalog and server prices diverge.
    const headerAmountUsd = paymentRequiredAmountUsd(requiredHeader);
    if (headerAmountUsd !== null && headerAmountUsd > this.maxUsd) {
      throw new PriceCapError(resourceId, headerAmountUsd, this.maxUsd);
    }

    const paidFetch = await this.makePaidFetch().catch((err) => {
      if (err instanceof PaymentRequiredError) {
        throw new PaymentRequiredError(resourceId, priceUsd, requiredHeader, err.message);
      }
      throw err;
    });

    const res = await paidFetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) {
      throw new Error(
        `Paid call to "${resourceId}" failed with HTTP ${res.status} after payment attempt. Check wallet USDC balance on Base and the PAYMENT-REQUIRED terms.`,
      );
    }
    const txHash = extractTxHash(res.headers);
    return { resourceId, priceUsd, txHash, data: await res.json() };
  }
}

/**
 * Decode an x402 v2 PAYMENT-REQUIRED header (base64 JSON) and return the
 * Base USDC amount in USD, or null when the header is absent/opaque.
 * USDC amounts are in 6-decimal base units.
 */
export function paymentRequiredAmountUsd(header: string | null): number | null {
  if (!header) return null;
  try {
    const text = header.trim().startsWith("{")
      ? header
      : Buffer.from(header, "base64").toString("utf8");
    const parsed = JSON.parse(text) as {
      accepts?: Array<{ network?: string; amount?: string; maxAmountRequired?: string }>;
    };
    const accepts = parsed.accepts ?? [];
    const base = accepts.find((a) => a.network === "eip155:8453") ?? accepts[0];
    const raw = base?.amount ?? base?.maxAmountRequired;
    if (raw === undefined) return null;
    const baseUnits = Number(raw);
    return Number.isFinite(baseUnits) ? baseUnits / 1_000_000 : null;
  } catch {
    return null;
  }
}

/** Pull a settlement tx hash out of x402 response headers when present. */
export function extractTxHash(headers: Headers): string | null {
  const direct =
    headers.get("x-payment-tx") ?? headers.get("payment-tx") ?? headers.get("x-transaction-hash");
  if (direct) return direct;
  const settlement =
    headers.get("payment-response") ?? headers.get("x-payment-response");
  if (settlement) {
    try {
      const decoded = JSON.parse(
        settlement.trim().startsWith("{")
          ? settlement
          : Buffer.from(settlement, "base64").toString("utf8"),
      ) as Record<string, unknown>;
      const tx = decoded.transaction ?? decoded.txHash ?? decoded.hash;
      if (typeof tx === "string" && tx.length > 0) return tx;
    } catch {
      // Header was opaque; fall through to the regex scan.
    }
    const m = settlement.match(/0x[0-9a-fA-F]{64}/);
    if (m) return m[0];
  }
  return null;
}

/** Build a client from environment variables (used by the examples). */
export function clientFromEnv(env: NodeJS.ProcessEnv = process.env): BlockchainIqClient {
  const maxUsd = env.BIQ_MAX_USD ? Number(env.BIQ_MAX_USD) : undefined;
  if (maxUsd !== undefined && (!Number.isFinite(maxUsd) || maxUsd < 0)) {
    throw new Error(`BIQ_MAX_USD must be a non-negative number, got "${env.BIQ_MAX_USD}"`);
  }
  return new BlockchainIqClient({
    baseUrl: env.BIQ_BASE_URL || undefined,
    maxUsd,
    privateKey: env.BIQ_PRIVATE_KEY || undefined,
  });
}
