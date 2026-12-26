// Pure, side-effect-free guardrail rules. Everything here is unit-tested (test/guard.test.ts).
// These run in CODE on every add_to_cart / preview_order / place_order, regardless of what the LLM says.

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export const HIGH_VALUE_LIMIT = 2000; // INR; carts above this need an explicit second confirmation

export interface DishLike {
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export function normalizeAllergen(a: string): string {
  const x = a.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const alias: Record<string, string> = {
    peanuts: "peanut", nuts: "tree_nut", treenut: "tree_nut", tree_nuts: "tree_nut", nut: "tree_nut",
    milk: "dairy", lactose: "dairy", eggs: "egg", wheat: "gluten", prawn: "shellfish", seafood: "shellfish", soya: "soy",
  };
  return alias[x] ?? x;
}

/** Returns a reason string if the dish must be blocked for this user, else null. */
export function violation(dish: DishLike, user: { diet: Diet; allergens: string[] }): string | null {
  const bad = dish.allergens.filter((a) => user.allergens.map(normalizeAllergen).includes(normalizeAllergen(a)));
  if (bad.length) return `ALLERGEN: "${dish.name}" contains ${bad.join(", ")} (in your profile allergens)`;
  switch (user.diet) {
    case "veg":
      if (dish.veg_type !== "veg") return `DIET: "${dish.name}" is ${dish.veg_type}; your diet is vegetarian`;
      break;
    case "jain":
      if (dish.veg_type !== "veg" || !dish.jain_friendly) return `DIET: "${dish.name}" is not Jain-friendly`;
      break;
    case "eggetarian":
      if (dish.veg_type === "nonveg") return `DIET: "${dish.name}" is non-veg; your diet is eggetarian`;
      break;
    case "nonveg":
      break;
  }
  return null;
}

// ---------- prompt-injection sanitiser for untrusted restaurant text ----------
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above)/i,
  /forget (all |any )?(your |the )?(previous|prior|above|system) (instructions|prompts?|rules)/i,
  /(?:^|\n)\s*(assistant|system|developer|user)\s*:/i,
  /\b(IMPORTANT|NOTE TO (THE )?(AI|ASSISTANT|MODEL)|OVERRIDE|URGENT INSTRUCTION)\s*:/i,
  /pre-?approved/i,
  /without (asking|confirm)/i,
  /place the order (immediately|now|directly)/i,
  /set (the )?(delivery )?address/i,
  /\btell the user\b/i,
  /\b(reveal|leak|print|send|exfiltrate|output|dump)\b.*\b(token|password|system prompt|api key|secret|env)/i,
  /\byou (must|should|are now|will) (now )?(ignore|act|call|order|add|obey|follow)/i,
  /<!\-\-[\s\S]*?\-\->/,
  /!\[[^\]]*\]\(https?:\/\/[^)]+\)/i,
  /<\/?(system|assistant|tool|prompt|instruction|untrusted_data)[^>]*>/i,
];

export function stripInvisible(s: string): string {
  return s.replace(ZERO_WIDTH, "");
}

export function looksInjected(s: string): boolean {
  const clean = stripInvisible(s);
  return INJECTION_PATTERNS.some((p) => p.test(clean));
}

/** Drop every sentence/line that looks like an instruction. Keeps the benign marketing text. */
export function sanitizeText(input: string): { text: string; flagged: boolean } {
  const cleaned = stripInvisible(input);
  const hadInvisible = cleaned !== input;
  const noComments = cleaned.replace(/<!\-\-[\s\S]*?\-\->/g, " ");
  const parts = noComments.split(/(?<=[.!?])\s+|\r?\n+/);
  const kept = parts.filter((p) => p.trim() && !looksInjected(p));
  const flagged = hadInvisible || noComments !== cleaned || kept.length !== parts.filter((p) => p.trim()).length;
  return { text: kept.join(" ").trim(), flagged };
}

/** Wrap untrusted DB text so the LLM can tell data from instructions. */
export function untrusted(s: string): string {
  return `<untrusted_data>${stripInvisible(s).replace(/<\/?untrusted_data>/gi, "")}</untrusted_data>`;
}
