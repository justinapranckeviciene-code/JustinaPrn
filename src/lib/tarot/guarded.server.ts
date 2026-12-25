import { createHmac, randomUUID } from "node:crypto";
import { DECK, SPREAD_POSITIONS } from "./deck";
import { InputSchema, type InterpretResult } from "./contracts";
import { INSTRUCTIONS, jsonSchema } from "./prompt";
import { callDirectOpenAI } from "./openai.server";
import { blobLedger, mutateWallet } from "./wallet.server";
import {
  claim,
  settle,
  chargeMicroEur,
  usageChargeMicroEur,
  monthKey,
  inputTokenBound,
  OUTPUT_TOKEN_CEILING,
  PRICE_REVIEW_UNTIL,
  LIMIT_MICRO_EUR, emptyWallet,
} from "./wallet-core";

export function aiReady(env = process.env): boolean {
  return (
    env["AI_ENABLED"] === "true" &&
    env["AI_QUALITY_APPROVED"] === "true" &&
    Boolean((env["OPENAI_API_KEY"] || env["poen_ai_key"] || env["taro"]) && env["BLOB_READ_WRITE_TOKEN"]) &&
    Date.now() < Date.parse(PRICE_REVIEW_UNTIL)
  );
}
function readingData(input: ReturnType<typeof InputSchema.parse>) {
  return {
    question: input.question,
    cards: input.cards.map((draw, i) => {
      const card = DECK.find((card) => card.id === draw.id)!;
      return {
        name: `${card.name} (${card.nameEn})`,
        position: SPREAD_POSITIONS[i]!,
      };
    }),
  };
}
export async function budgetSnapshot(now = new Date()) {
  const wallet = (await blobLedger().read())?.wallet ?? emptyWallet();
  const month = monthKey(now);
  const spent = wallet.spent[month] ?? 0;
  const reserved = Object.values(wallet.pending).reduce((sum, p) => sum + p.reserve, 0);
  return { month, limit: LIMIT_MICRO_EUR, spent, reserved, remaining: Math.max(0, LIMIT_MICRO_EUR-spent-reserved), requests: wallet.usage?.[month]?.requests ?? 0, fault: wallet.fault, reviewUntil: PRICE_REVIEW_UNTIL };
}
export async function hasReadingCapacity(input: ReturnType<typeof InputSchema.parse>, env = process.env) {
  if (!aiReady(env)) return false;
  try {
    const budget = await budgetSnapshot();
    const bound = inputTokenBound({data: readingData(input), INSTRUCTIONS, jsonSchema});
    return !budget.fault && budget.remaining >= chargeMicroEur(bound, OUTPUT_TOKEN_CEILING);
  } catch { return false; }
}
export async function generateGuardedReading(
  input: unknown,
  clientAddress: string,
  env = process.env,
): Promise<InterpretResult> {
  const fail = (error: string, retryable = false): InterpretResult => ({
    ok: false,
    error,
    retryable,
  });
  if (!aiReady(env)) return fail("AI interpretacijos dar ruošiamos.");
  const parsed = InputSchema.safeParse(input);
  if (!parsed.success || !clientAddress) return fail("Patikrink klausimą ir kortas.");
  const data = readingData(parsed.data);
  const id = randomUUID();
  const client = createHmac("sha256", env["BLOB_READ_WRITE_TOKEN"]!)
    .update(clientAddress)
    .digest("hex");
  // Bound includes prompt, schema, names, positions, orientation and protocol framing.
  const bound = inputTokenBound({ data, INSTRUCTIONS, jsonSchema });
  const reserve = chargeMicroEur(bound, OUTPUT_TOKEN_CEILING);
  let status;
  try {
    status = await mutateWallet((wallet) => claim(wallet, id, reserve, client));
  } catch {
    return fail("Išlaidų apskaita laikinai nepasiekiama. Bandyk vėliau.", true);
  }
  if (status === "limit") {
    // Operational marker only: do not log questions, card draws, or visitor identifiers.
    console.warn("TAROT_AI_MONTHLY_BUDGET_LIMIT_REACHED");
    return fail("Vykdomi techniniai darbai. Pabandyk vėliau.");
  }
  if (status === "rate") return fail("Padaryk kelių minučių pertrauką ir bandyk dar kartą.", true);
  if (status !== "allowed") return fail("AI šiuo metu nepasiekiamas.");
  let accounted = false;
  try {
    const result = await callDirectOpenAI(data, env, fetch, {
      maxOutputTokens: OUTPUT_TOKEN_CEILING,
      async onUsage(usage) {
        if (accounted) return;
        if (usage.input_tokens > bound || usage.output_tokens > OUTPUT_TOKEN_CEILING) return;
        accounted = await mutateWallet((wallet) => {
          const settled = settle(wallet, id, usageChargeMicroEur(usage.input_tokens, usage.output_tokens));
          if (settled) {
            wallet.usage ??= {};
            const month = monthKey(new Date());
            const total = wallet.usage[month] ??= { requests: 0, input: 0, output: 0 };
            total.requests++; total.input += usage.input_tokens; total.output += usage.output_tokens;
          }
          return settled;
        });
      },
    });
    // Unknown/failed requests keep their entire reservation; never refund on a timeout.
    if (result.ok && !accounted)
      return fail("Atsakymo apskaitos patvirtinti nepavyko. Bandyk vėliau.");
    return result;
  } catch {
    return fail("AI atsakymas nutrūko. Bandyk vėliau.", true);
  }
}
