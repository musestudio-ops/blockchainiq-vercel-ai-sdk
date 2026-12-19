/**
 * Minimal Vercel AI SDK agent using the Blockchain IQ tools.
 *
 *   OPENAI_API_KEY=... npm run agent
 *   BIQ_PRIVATE_KEY=0x... OPENAI_API_KEY=... npm run agent -- "What paid BTC data can you get for under 5 cents?"
 *
 * Any AI SDK provider works; OpenAI is used here as the example.
 * Without BIQ_PRIVATE_KEY the agent still answers from the free tools
 * and explains the wallet requirement if a paid resource is needed.
 */
import { generateText, stepCountIs } from "ai";
import { openai } from "@ai-sdk/openai";
import { blockchainIqTools, clientFromEnv } from "../src/index.js";

async function main() {
  const prompt =
    process.argv.slice(2).join(" ") ||
    "Give me a Bitcoin network brief for the latest day, with sources. Then list any paid Blockchain IQ resources that cost 5 cents or less.";
  const client = clientFromEnv();
  const { text, steps } = await generateText({
    model: openai("gpt-4o-mini"),
    tools: blockchainIqTools(client),
    stopWhen: stepCountIs(6),
    system:
      "You are a market-data assistant. Use the Blockchain IQ tools for every number you state. Always carry the source credit and the 'not investment advice' disclaimer into your answer. If a paid tool reports a price-cap or wallet error, explain it plainly instead of retrying.",
    prompt,
  });
  console.log(text);
  console.log(`\n(tool steps: ${steps.length})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
