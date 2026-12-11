/**
 * Database-backed tests for accessReview. These run the real SQL against test-data.sql, so
 * they catch column-name and join mistakes that the mocked tests in access-review.test.ts can't.
 */
import type { APIGatewayProxyEvent } from "aws-lambda";
import { query } from "../lambda/db";
import {
  accessReview,
  AccessReviewResultCompleted,
  handler,
  sectionTitles,
} from "../lambda/reviews/access-review";
import { describeWithDatabase, IDS } from "./db/describe-with-database";

/** PINs from test-data.sql */
const REVIEW1_PIN = "482913";
const REVIEW2_PIN = "730561";

/** A second completed review on rubric1 with only 2 of 10 questions answered */
const PARTIAL_ID = "66666666-0000-4000-8000-000000000003";
const PARTIAL_PIN = "111111";

/** Rubric 1's questions from test-data.sql, by section */
const RUBRIC1_QUESTIONS = [
  [
    "Is key relevant literature cited?",
    "Is there a clearly stated hypothesis?",
  ],
  [
    "Are all chemical and biological materials identified with their source?",
    "Is the source of the plant material and explant documented?",
  ],
  [
    "Are culture conditions (medium, light, temperature) fully specified?",
    "Could another lab reproduce the protocol from the description?",
  ],
  [
    "Are biological replicates sufficient and reported?",
    "Are the statistical tests appropriate and described?",
  ],
  [
    "Do the conclusions follow from the data?",
    "Are raw data or supplementary materials available?",
  ],
];

/** Review 1's [score, reasoning] for each question, in the same order as RUBRIC1_QUESTIONS */
const REVIEW1_ANSWERS: [number, string][][] = [
  [
    [5, "All key prior studies on coffee embryogenesis are cited."],
    [4, "Hypothesis is present but buried in the last paragraph."],
  ],
  [
    [4, "One growth regulator is missing a product number."],
    [3, "Cultivar is named but the explant age is not given."],
  ],
  [
    [5, "Medium, photoperiod and temperature are fully specified."],
    [5, "Protocol is detailed enough to repeat exactly."],
  ],
  [
    [3, "Only two biological replicates per treatment."],
    [4, "ANOVA is appropriate; the post-hoc test is not named."],
  ],
  [
    [4, "Conclusions slightly overstate the yield improvement."],
    [5, "Raw counts are provided as supplementary data."],
  ],
];

/**
 * Inserts a completed review of journal1Issue1Paper2 using rubric1, with no reviewer name
 * and only two answers (one with NULL reasoning).
 */
async function createPartialReview(): Promise<void> {
  await query(
    `INSERT INTO reviews (id, rubric_id, paper_id, pin, completed)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, true)`,
    [PARTIAL_ID, IDS.rubric1, IDS.journal1Issue1Paper2, PARTIAL_PIN],
  );
  await query(
    `INSERT INTO rubric_answers
       (rubric_question_rubric_id, rubric_question_section, rubric_question_index, review_id, score, reasoning)
     VALUES ($1::uuid, 1, 1, $2::uuid, 3, NULL),
            ($1::uuid, 1, 2, $2::uuid, 4, 'Clear hypothesis.')`,
    [IDS.rubric1, PARTIAL_ID],
  );
}

/** Calls accessReview, fails the test unless it returned a completed review, and parses its string */
async function accessCompleted(reviewID: string, pin: string) {
  const result = await accessReview({ reviewID, pin });
  if ("error" in result) throw new Error(result.error);
  if (!result.completed) throw new Error("Expected a completed review");
  return {
    result: result as AccessReviewResultCompleted,
    review: JSON.parse(result.reviewString),
  };
}

function createEvent(reviewID: string, pin: string): APIGatewayProxyEvent {
  return {
    pathParameters: { reviewID },
    body: JSON.stringify({ pin }),
  } as unknown as APIGatewayProxyEvent;
}

describeWithDatabase("accessReview (database)", () => {
  // Completed reviews

  it("returns the full review string for a completed review", async () => {
    const { result, review } = await accessCompleted(IDS.review1, REVIEW1_PIN);

    expect(result).toEqual({
      statusCode: 200,
      reviewID: IDS.review1,
      rubricID: IDS.rubric1,
      paperID: IDS.journal1Issue1Paper1,
      pin: REVIEW1_PIN,
      completed: true,
      reviewString: expect.any(String),
    });

    expect(review).toEqual({
      paperName: "Somatic Embryogenesis in Coffea arabica Leaf Explants",
      reviewerName: "Riley Reviewer",
      rubricTitle: "In Vitro Plant Culture Rubric",
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
      givenScore: 42,
      maxScore: 50,
      quality: "high",
      sections: sectionTitles.map((title, s) => ({
        title,
        givenScore: REVIEW1_ANSWERS[s][0][0] + REVIEW1_ANSWERS[s][1][0],
        maxScore: 10,
        questions: RUBRIC1_QUESTIONS[s].map((question, q) => ({
          question,
          givenScore: REVIEW1_ANSWERS[s][q][0],
          explanations: REVIEW1_ANSWERS[s][q][1],
        })),
      })),
    });
  });

  it("keeps the paper and rubric titles separate", async () => {
    // Both columns are named "title" in SQL; without aliases one overwrites the other
    const { review } = await accessCompleted(IDS.review1, REVIEW1_PIN);

    expect(review.paperName).toBe(
      "Somatic Embryogenesis in Coffea arabica Leaf Explants",
    );
    expect(review.rubricTitle).toBe("In Vitro Plant Culture Rubric");
  });

  it("ignores answers from other reviews that use the same rubric", async () => {
    await createPartialReview();

    const { review } = await accessCompleted(IDS.review1, REVIEW1_PIN);

    expect(review.givenScore).toBe(42);
    for (const section of review.sections) {
      expect(section.questions).toHaveLength(2);
    }
  });

  it("includes unanswered questions with a score of 0", async () => {
    await createPartialReview();

    const { review } = await accessCompleted(PARTIAL_ID, PARTIAL_PIN);

    // Every rubric question appears, even the 8 with no answer
    expect(
      review.sections.map((s: { questions: unknown[] }) => s.questions.length),
    ).toEqual([2, 2, 2, 2, 2]);

    expect(review.sections[0].questions).toEqual([
      {
        question: RUBRIC1_QUESTIONS[0][0],
        givenScore: 3,
        explanations: "", // NULL reasoning
      },
      {
        question: RUBRIC1_QUESTIONS[0][1],
        givenScore: 4,
        explanations: "Clear hypothesis.",
      },
    ]);
    expect(review.sections[1].questions[0]).toEqual({
      question: RUBRIC1_QUESTIONS[1][0],
      givenScore: 0,
      explanations: "",
    });

    expect(review.givenScore).toBe(7);
    expect(review.maxScore).toBe(50);
    expect(review.quality).toBe("low"); // 7 <= rubric1's low threshold of 25
    expect(review.reviewerName).toBeNull();
    expect(review.paperName).toBe(
      "Light Quality Effects on Shoot Proliferation of Blueberry",
    );
  });

  // In-progress reviews

  it("returns the answers array for a review that isn't completed", async () => {
    const result = await accessReview({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
    });
    if ("error" in result) throw new Error(result.error);

    expect(result.completed).toBe(false);
    expect(result).not.toHaveProperty("reviewString");
    if (result.completed) return; // narrow for TypeScript

    // Review 2 has 5 answers; order isn't guaranteed, so compare sorted
    expect(result.answers).toHaveLength(5);
    expect(result.answers.map((a) => a.score).sort()).toEqual([2, 2, 3, 4, 4]);
  });

  // Errors

  it("rejects the wrong PIN for a completed review without building the string", async () => {
    const result = await accessReview({
      reviewID: IDS.review1,
      pin: REVIEW2_PIN,
    });

    expect(result).toEqual({ statusCode: 403, error: "Incorrect pin" });
  });

  // PIN checks

  it("accepts the correct PIN for a completed review", async () => {
    const result = await accessReview({
      reviewID: IDS.review1,
      pin: REVIEW1_PIN,
    });

    expect(result.statusCode).toBe(200);
    expect(result).not.toHaveProperty("error");
  });

  it("accepts the correct PIN for an in-progress review", async () => {
    const result = await accessReview({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
    });

    expect(result.statusCode).toBe(200);
    expect(result).not.toHaveProperty("error");
  });

  it("accepts the PIN returned when the review was created", async () => {
    // Use whatever PIN is actually stored, as create-review would return it
    const { rows } = await query<{ pin: string }>(
      "SELECT pin FROM reviews WHERE id = $1::uuid",
      [IDS.review1],
    );

    const response = await handler(createEvent(IDS.review1, rows[0].pin));

    expect(response.statusCode).toBe(200);
  });

  it("accepts the correct PIN with surrounding whitespace through the handler", async () => {
    const response = await handler(
      createEvent(IDS.review1, `  ${REVIEW1_PIN}\n`),
    );

    expect(response.statusCode).toBe(200);
  });

  it("rejects another review's PIN", async () => {
    // review2's PIN is correct for review2, but not for review1
    const result = await accessReview({
      reviewID: IDS.review1,
      pin: REVIEW2_PIN,
    });

    expect(result).toEqual({ statusCode: 403, error: "Incorrect pin" });
  });

  it("rejects a PIN sent as a number instead of a string", async () => {
    const event = {
      pathParameters: { reviewID: IDS.review1 },
      body: JSON.stringify({ pin: Number(REVIEW1_PIN) }),
    } as unknown as APIGatewayProxyEvent;

    const response = await handler(event);

    expect(response.statusCode).toBe(400);
  });

  // Handler

  it("returns the review string through the handler", async () => {
    const response = await handler(createEvent(IDS.review1, REVIEW1_PIN));

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.completed).toBe(true);
    expect(body).not.toHaveProperty("statusCode");
    expect(JSON.parse(body.reviewString).givenScore).toBe(42);
  });
});
