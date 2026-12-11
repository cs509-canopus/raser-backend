export interface GenerateReviewStringArgs {
  paperName: string;
  reviewerName?: string;
  rubricTitle: string;
  highQualityThreshold: number;
  lowQualityThreshold: number;
  sections: {
    title: string;
    questions: {
      question: string;
      givenScore: number;
      explanations: string;
    }[];
  }[];
}

const MAX_SCORE_PER_QUESTION = 5;

type Section = GenerateReviewStringArgs["sections"][number];

/** Keeps a single answer inside the valid 0–5 range (and treats NaN as 0). */
function clampQuestionScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(Math.max(score, 0), MAX_SCORE_PER_QUESTION);
}

function computeReviewScores(sections: Section[]) {
  // Flatten: [[q1, q2], [q3]] -> [q1, q2, q3]
  const questions = sections.flatMap((section) => section.questions);

  const maxScore = questions.length * MAX_SCORE_PER_QUESTION;
  const givenScore = questions.reduce(
    (sum, q) => sum + clampQuestionScore(q.givenScore),
    0,
  );

  return { maxScore, givenScore };
}

export function generateReviewString(args: GenerateReviewStringArgs): string {
  const { maxScore, givenScore } = computeReviewScores(args.sections);
  const sectionScores = args.sections.map((section) => ({
    title: section.title,
    ...computeReviewScores([section]),
  }));

  const reviewInfo = {
    ...args,
    givenScore,
    maxScore,
    quality:
      givenScore <= args.lowQualityThreshold
        ? "low"
        : givenScore >= args.highQualityThreshold
          ? "high"
          : "medium",
    sections: args.sections.map((section, idx) => ({
      ...section,
      givenScore: sectionScores[idx].givenScore,
      maxScore: section.questions.length * MAX_SCORE_PER_QUESTION,
    })),
  };

  return JSON.stringify(reviewInfo);
}
