export type CaseName = "kebab" | "snake" | "camel" | "pascal";

export const CASE_NAMES: readonly CaseName[] = [
  "kebab",
  "snake",
  "camel",
  "pascal",
] as const;

// ASCII-only word pattern: matches acronym runs ("HTTP"), capitalized
// words ("World"), and lowercase runs ("hello").
const WORD_SOURCE = "[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+";

/**
 * Splits text into lowercase words using ASCII word boundaries. Handles
 * spaces, underscores, punctuation, and camelCase / PascalCase / acronym
 * boundaries ("HTTPServer" -> http, server).
 */
export function splitWords(text: string): string[] {
  return text
    .match(new RegExp(WORD_SOURCE, "g"))!
    .map((word) => word.toLowerCase());
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function transformWord(word: string, index: number, name: CaseName): string {
  if (name === "camel" && index === 0) {
    return word;
  }
  if (name === "camel" || name === "pascal") {
    return capitalize(word);
  }
  return word;
}

function joinerFor(name: CaseName): string {
  if (name === "snake") {
    return "_";
  }
  if (name === "kebab") {
    return "-";
  }
  return "";
}

/**
 * Converts the raw gap between two words into its contribution to the
 * output. Whitespace and underscore runs become the case separator (or
 * nothing for camel/pascal); other ASCII characters pass through unchanged.
 */
function convertGap(gap: string, joiner: string): string {
  return gap
    .replace(/[^\x00-\x7f]/g, "")
    .replace(/[\s_]+/g, joiner);
}

/**
 * Converts text to the requested case ("kebab", "snake", "camel", "pascal").
 * Words are found with ASCII word boundaries, joined with the case
 * separator, and case-adjusted per the target. Throws for an unknown case.
 */
export function convertCase(text: string, name: CaseName): string {
  if (!CASE_NAMES.includes(name)) {
    throw new Error(`unknown case: ${String(name)}`);
  }
  const words = splitWords(text);
  const joiner = joinerFor(name);
  const pattern = new RegExp(WORD_SOURCE, "g");
  let result = "";
  let prevEnd = 0;
  let wordIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const gap = text.slice(prevEnd, match.index);
    if (wordIndex > 0) {
      result += gap === "" ? joiner : convertGap(gap, joiner);
    } else {
      result += convertGap(gap, joiner);
    }
    result += transformWord(words[wordIndex], wordIndex, name);
    wordIndex += 1;
    prevEnd = match.index + match[0].length;
  }
  result += convertGap(text.slice(prevEnd), joiner);
  return result;
}

/**
 * Builds a URL from a base and the converted slug.
 */
export function buildUrl(base: string, slug: string): string {
  return base + "/" + slug;
}
