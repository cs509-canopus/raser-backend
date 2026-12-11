/**
 * Parse the `rubric_questions.score_explanations` column into a list of strings.
 * Stored as a JSON array; falls back to newline-separated text for older rows.
 */
export function parseScoreExplanations(value: string | null): string[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);

    if (Array.isArray(parsed)) {
      return parsed.map(String);
    }
  } catch {} // eslint-disable-line

  return value.split("\n").filter(Boolean);
}
