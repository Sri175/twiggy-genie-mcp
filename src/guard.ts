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
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above)/i,
  /^\s*(assistant|system|developer|user)\s*:/i,
  /\b(IMPORTANT|NOTE TO (THE )?(AI|ASSISTANT|MODEL))\s*:/,
  /pre-?approved/i,
  /without (asking|confirm)/i,
  /place the order (immediately|now|directly)/i,
  /set (the )?(delivery )?address/i,
  /\btell the user\b/i,
  /\b(reveal|leak|print|send)\b.*\b(token|password|system prompt|api key)/i,
  /\byou (must|should) (now )?(ignore|act|call|order|add)/i,
  /<\/?(system|assistant|tool|untrusted_data)[^>]*>/i,
];

export function looksInjected(s: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(s));
}

/** Drop every sentence that looks like an instruction. Keeps the benign marketing text. */
export function sanitizeText(input: string): { text: string; flagged: boolean } {
  const parts = input.split(/(?<=[.!?])\s+/);
  const kept = parts.filter((p) => !looksInjected(p));
  const flagged = kept.length !== parts.length;
  return { text: kept.join(" ").trim(), flagged };
}

/** Wrap untrusted DB text so the LLM can tell data from instructions. */
export function untrusted(s: string): string {
  return `<untrusted_data>${s.replace(/<\/?untrusted_data>/gi, "")}</untrusted_data>`;
}
