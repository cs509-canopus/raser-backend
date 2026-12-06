import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { getReview, handler } from "../lambda/reviews/get-review";
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { buildEvent } from "./helpers/events";

/** A valid UUID that no review has */
const MISSING_ID = "66666666-0000-4000-8000-0000000000ff";

/** A completed review on journal1Issue1Paper2 with no reviewer info and one unexplained score */
const ANONYMOUS_ID = "66666666-0000-4000-8000-000000000003";

/** Review 1's answers from test-data.sql, ordered by section then index */
const REVIEW1_ANSWERS = [
  [1, 1, 5, "All key prior studies on coffee embryogenesis are cited."],
  [1, 2, 4, "Hypothesis is present but buried in the last paragraph."],
  [2, 1, 4, "One growth regulator is missing a product number."],
  [2, 2, 3, "Cultivar is named but the explant age is not given."],
  [3, 1, 5, "Medium, photoperiod and temperature are fully specified."],
  [3, 2, 5, "Protocol is detailed enough to repeat exactly."],
  [4, 1, 3, "Only two biological replicates per treatment."],
  [4, 2, 4, "ANOVA is appropriate; the post-hoc test is not named."],
  [5, 1, 4, "Conclusions slightly overstate the yield improvement."],
  [5, 2, 5, "Raw counts are provided as supplementary data."],
].map(([questionSection, questionIndex, score, reasoning]) => ({
  questionSection,
  questionIndex,
  score,
  reasoning,
}));

/**
 * Inserts a completed review of journal1Issue1Paper2 (owned by editor1) using rubric1,
 * with NULL reviewer name and email, and two answers, one with NULL reasoning.
 */
async function createAnonymousReview(): Promise<void> {
  await query(
    `INSERT INTO reviews (id, rubric_id, paper_id, pin, completed, due_date, total_score, created_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, '111111', true, '2026-03-01T12:00:00Z', 7, '2026-02-01T23:59:59Z')`,
    [ANONYMOUS_ID, IDS.rubric1, IDS.journal1Issue1Paper2],
  );
  await query(
    `INSERT INTO rubric_answers
       (rubric_question_rubric_id, rubric_question_section, rubric_question_index, review_id, score, reasoning)
     VALUES ($1::uuid, 1, 1, $2::uuid, 3, NULL),
            ($1::uuid, 1, 2, $2::uuid, 4, 'Clear hypothesis.')`,
    [IDS.rubric1, ANONYMOUS_ID],
  );
}

/** Reads a fixture under test/events/ReadReview/ (plain JSON, so the SAM runner can use it too) */
function readFixture(name: string) {
  const file = path.join(__dirname, "events", "ReadReview", name);
  return JSON.parse(readFileSync(file, "utf8"));
}

describeWithDatabase("getReview", () => {
  // Success

  it("returns a completed review to the owner of the paper's journal", async () => {
    const result = await getReview({
      userID: IDS.editor1,
      reviewID: IDS.review1,
    });
    if ("error" in result) throw new Error(result.error);

    expect(result).toEqual({
      statusCode: 200,
      reviewID: IDS.review1,
      rubricID: IDS.rubric1,
      paperID: IDS.journal1Issue1Paper1,
      deadline: new Date("2026-02-01T23:59:59Z"),
      createdAt: new Date("2026-01-06T09:00:00Z"),
      answers: REVIEW1_ANSWERS,
      totalScore: 42,
      reviewerName: "Riley Reviewer",
      reviewerEmail: "riley@example.com",
    });
  });

  it("returns scores and total as numbers, not NUMERIC strings", async () => {
    const result = await getReview({
      userID: IDS.editor1,
      reviewID: IDS.review1,
    });
    if ("error" in result) throw new Error(result.error);

    expect(typeof result.totalScore).toBe("number");
    for (const answer of result.answers) {
      expect(typeof answer.score).toBe("number");
    }
  });

  it("returns null reviewer info and null reasoning when they are not set", async () => {
    await createAnonymousReview();

    const result = await getReview({
      userID: IDS.editor1,
      reviewID: ANONYMOUS_ID,
    });
    if ("error" in result) throw new Error(result.error);

    expect(result).toEqual({
      statusCode: 200,
      reviewID: ANONYMOUS_ID,
      rubricID: IDS.rubric1,
      paperID: IDS.journal1Issue1Paper2,
      deadline: new Date("2026-03-01T12:00:00Z"),
      createdAt: new Date("2026-02-01T23:59:59Z"),
      answers: [
        { questionSection: 1, questionIndex: 1, score: 3, reasoning: null },
        {
          questionSection: 1,
          questionIndex: 2,
          score: 4,
          reasoning: "Clear hypothesis.",
        },
      ],
      totalScore: 7,
      reviewerName: null,
      reviewerEmail: null,
    });
  });

  // Failure

  it("returns 404 when no review has the ID", async () => {
    const result = await getReview({
      userID: IDS.editor1,
      reviewID: MISSING_ID,
    });
    expect(result).toMatchObject({ statusCode: 404 });
    expect(result).toHaveProperty("error");
  });

  it("returns 404 when the review is on a paper in another user's journal", async () => {
    const result = await getReview({
      userID: IDS.editor2,
      reviewID: IDS.review1,
    });
    expect(result).toMatchObject({ statusCode: 404 });
    expect(result).toHaveProperty("error");
  });

  it("returns 404 to the designer of the review's rubric", async () => {
    // designer1 made rubric1, which review1 uses, but does not own the paper
    const result = await getReview({
      userID: IDS.designer1,
      reviewID: IDS.review1,
    });
    expect(result).toMatchObject({ statusCode: 404 });
  });

  it("returns 400 when the review is the user's but is not completed", async () => {
    const result = await getReview({
      userID: IDS.editor2,
      reviewID: IDS.review2,
    });
    expect(result).toMatchObject({ statusCode: 400 });
    expect(result).toHaveProperty("error");
  });

  it("returns 404, not 400, for another user's incomplete review", async () => {
    // Ownership is checked first, so a non-owner can't learn the review's state
    const result = await getReview({
      userID: IDS.editor1,
      reviewID: IDS.review2,
    });
    expect(result).toMatchObject({ statusCode: 404 });
  });
});

describeWithDatabase("getReview handler", () => {
  it("returns 200 and the review for the ReadReview event", async () => {
    const event = readFixture(
      "read-review.event.jsonc",
    ) as APIGatewayProxyEvent;
    const expected = readFixture("read-review.expected.jsonc");

    const result = await handler(event);

    expect(result.statusCode).toBe(expected.statusCode);
    expect(result.headers).toEqual(expected.headers);
    expect(JSON.parse(result.body)).toEqual(JSON.parse(expected.body));
  });

  it("returns 404 for the ReadReview event when sent by another user", async () => {
    const event = readFixture("read-review.event.jsonc");
    event.requestContext.authorizer.claims.sub = IDS.editor2;

    const result = await handler(event as APIGatewayProxyEvent);

    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body)).toHaveProperty("error");
  });

  it("does not put statusCode in the response body", async () => {
    const result = await handler(
      buildEvent({
        userID: IDS.editor1,
        pathParameters: { reviewID: IDS.review1 },
      }),
    );
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).not.toHaveProperty("statusCode");
  });

  it("returns 400 when reviewID is not a UUID", async () => {
    const result = await handler(
      buildEvent({
        userID: IDS.editor1,
        pathParameters: { reviewID: "not-a-uuid" },
      }),
    );
    expect(result.statusCode).toBe(400);
  });

  it("returns 400 when reviewID is missing", async () => {
    const result = await handler(buildEvent({ userID: IDS.editor1 }));
    expect(result.statusCode).toBe(400);
  });

  it("returns 401 without a logged-in user", async () => {
    const result = await handler(
      buildEvent({ pathParameters: { reviewID: IDS.review1 } }),
    );
    expect(result.statusCode).toBe(401);
  });
});
