export type CaseName = "kebab" | "snake" | "camel" | "pascal";

export const CASE_NAMES: readonly CaseName[] = [
  "kebab",
  "snake",
  "camel",
  "pascal",
] as const;

// Matches runs of ASCII letters/digits: acronym runs ("HTTP", "V2"),
// capitalized words ("World"), and lowercase runs ("hello").
const WORD_PATTERN = /[A-Z]+[0-9]*(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g;

/**
 * Splits text into lowercase words using ASCII word boundaries. Handles
 * spaces, underscores, punctuation, and camelCase / PascalCase / acronym
 * boundaries ("HTTPServer" -> http, server). Returns an empty array when the
 * text contains no words.
 */
export function splitWords(text: string): string[] {
  return (text.match(WORD_PATTERN) ?? []).map((word) => word.toLowerCase());
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Converts text to the requested case ("kebab", "snake", "camel", "pascal").
 * Words are joined with the case separator; characters between words
 * (whitespace, underscores, punctuation) are normalized to that separator,
 * and leading/trailing punctuation is dropped. Throws for an unknown case.
 */
export function convertCase(text: string, name: CaseName): string {
  if (!CASE_NAMES.includes(name)) {
    throw new Error(`unknown case: ${String(name)}`);
  }
  const words = splitWords(text);
  switch (name) {
    case "kebab":
      return words.join("-");
    case "snake":
      return words.join("_");
    case "camel":
      return words
        .map((word, index) => (index === 0 ? word : capitalize(word)))
        .join("");
    case "pascal":
      return words.map(capitalize).join("");
  }
}

/**
 * Builds a URL from a base and the converted slug.
 */
export function buildUrl(base: string, slug: string): string {
  return base + "/" + slug;
}
