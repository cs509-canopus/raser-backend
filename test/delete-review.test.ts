import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { deleteReview, handler } from "../lambda/reviews/delete-review";
import { query, withTransaction } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { buildEvent } from "./helpers/events";

// withTransaction runs the real implementation unless a test overrides it
jest.mock("../lambda/db", () => {
  const actual = jest.requireActual("../lambda/db");
  return { ...actual, withTransaction: jest.fn(actual.withTransaction) };
});
const mockWithTransaction = jest.mocked(withTransaction);

/** A valid UUID that no review has */
const MISSING_ID = "66666666-0000-4000-8000-0000000000ff";

/** An unstarted review on journal1Issue1Paper2 (owned by editor1), see `createUnstartedReview` */
const UNSTARTED_ID = "66666666-0000-4000-8000-000000000003";

/**
 * Inserts an unstarted review (not completed, no answers) of journal1Issue1Paper2, which
 * editor1 owns, using rubric1. Both reviews in test-data.sql have been started.
 */
async function createUnstartedReview(): Promise<void> {
  await query(
    `INSERT INTO reviews (id, rubric_id, paper_id, reviewer_name, reviewer_email, pin, completed, due_date)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'Jordan Reviewer', 'jordan@example.com', '123456', false, '2030-01-01T23:59:59Z')`,
    [UNSTARTED_ID, IDS.rubric1, IDS.journal1Issue1Paper2],
  );
}

/**
 * Inserts an answer to rubric1's question (1, `index`) on the unstarted review
 */
async function addAnswer(
  index: number,
  score: number | null,
  reasoning: string | null,
): Promise<void> {
  await query(
    `INSERT INTO rubric_answers
       (rubric_question_rubric_id, rubric_question_section, rubric_question_index, review_id, score, reasoning)
     VALUES ($1::uuid, 1, $2, $3::uuid, $4, $5)`,
    [IDS.rubric1, index, UNSTARTED_ID, score, reasoning],
  );
}

/** Returns whether a review with ID `reviewID` exists */
async function reviewExists(reviewID: string): Promise<boolean> {
  const { rowCount } = await query(
    "SELECT 1 FROM reviews WHERE id = $1::uuid",
    [reviewID],
  );
  return rowCount === 1;
}

/** Returns the number of answers on the review with ID `reviewID` */
async function countAnswers(reviewID: string): Promise<number> {
  const { rows } = await query(
    "SELECT count(*)::int AS count FROM rubric_answers WHERE review_id = $1::uuid",
    [reviewID],
  );
  return rows[0].count;
}

/** Reads a fixture under test/events/UnassignReviewer/ (plain JSON, so the SAM runner can use it too) */
function readFixture(name: string) {
  const file = path.join(__dirname, "events", "UnassignReviewer", name);
  return JSON.parse(readFileSync(file, "utf8"));
}

describeWithDatabase("deleteReview", () => {
  // Success

  it("deletes an unstarted review on a paper the user owns", async () => {
    await createUnstartedReview();

    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toEqual({ statusCode: 200, reviewID: UNSTARTED_ID });
    expect(await reviewExists(UNSTARTED_ID)).toBe(false);

    // Make sure no other reviews were deleted
    expect(await reviewExists(IDS.review1)).toBe(true);
    expect(await reviewExists(IDS.review2)).toBe(true);
    expect(await countAnswers(IDS.review1)).toBe(10);
    expect(await countAnswers(IDS.review2)).toBe(5);
  });

  it("deletes answers that have no score or reasoning along with the review", async () => {
    await createUnstartedReview();
    await addAnswer(1, null, null);
    await addAnswer(2, null, null);

    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toEqual({ statusCode: 200, reviewID: UNSTARTED_ID });
    expect(await reviewExists(UNSTARTED_ID)).toBe(false);
    expect(await countAnswers(UNSTARTED_ID)).toBe(0);
  });

  // Failure

  it("returns 404 when no review has the ID", async () => {
    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: MISSING_ID,
    });

    expect(result).toEqual({
      statusCode: 404,
      error: `Review not found: ${MISSING_ID}`,
    });
  });

  it("returns 404 when the review is on a paper in another user's journal", async () => {
    await createUnstartedReview();

    const result = await deleteReview({
      userID: IDS.editor2,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toEqual({
      statusCode: 404,
      error: `Review not found: ${UNSTARTED_ID}`,
    });
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });

  it("returns 404 to the designer of the review's rubric", async () => {
    // designer1 made rubric1, which the review uses, but does not own the paper
    await createUnstartedReview();

    const result = await deleteReview({
      userID: IDS.designer1,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toMatchObject({ statusCode: 404 });
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });

  it("returns 400 when the review is in progress", async () => {
    // review2 has 5 of 10 questions answered
    const result = await deleteReview({
      userID: IDS.editor2,
      reviewID: IDS.review2,
    });

    expect(result).toEqual({
      statusCode: 400,
      error: "Review already started",
    });
    expect(await reviewExists(IDS.review2)).toBe(true);
    expect(await countAnswers(IDS.review2)).toBe(5);
  });

  it("returns 400 when the review is completed", async () => {
    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: IDS.review1,
    });

    expect(result).toEqual({
      statusCode: 400,
      error: "Review already started",
    });
    expect(await reviewExists(IDS.review1)).toBe(true);
    expect(await countAnswers(IDS.review1)).toBe(10);
  });

  it("returns 400 when the review is marked completed but has no answers", async () => {
    await createUnstartedReview();
    await query("UPDATE reviews SET completed = true WHERE id = $1::uuid", [
      UNSTARTED_ID,
    ]);

    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toEqual({
      statusCode: 400,
      error: "Review already started",
    });
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });

  it.each([
    { filled: "a score", score: 3, reasoning: null },
    { filled: "reasoning", score: null, reasoning: "Clear hypothesis." },
  ])(
    "returns 400 when one answer has only $filled",
    async ({ score, reasoning }) => {
      await createUnstartedReview();
      await addAnswer(1, null, null);
      await addAnswer(2, score, reasoning);

      const result = await deleteReview({
        userID: IDS.editor1,
        reviewID: UNSTARTED_ID,
      });

      expect(result).toEqual({
        statusCode: 400,
        error: "Review already started",
      });
      expect(await reviewExists(UNSTARTED_ID)).toBe(true);
      expect(await countAnswers(UNSTARTED_ID)).toBe(2);
    },
  );

  it("returns 404, not 400, for another user's started review", async () => {
    // Ownership is checked first, so a non-owner can't learn the review's state
    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: IDS.review2,
    });

    expect(result).toMatchObject({ statusCode: 404 });
    expect(await reviewExists(IDS.review2)).toBe(true);
  });

  it("returns 500 when the database fails", async () => {
    await createUnstartedReview();
    mockWithTransaction.mockRejectedValueOnce(new Error("database is down"));

    const result = await deleteReview({
      userID: IDS.editor1,
      reviewID: UNSTARTED_ID,
    });

    expect(result).toEqual({
      statusCode: 500,
      error: "Failed to delete review",
    });
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });
});

describeWithDatabase("deleteReview handler", () => {
  it("returns 200 and the review ID for the UnassignReviewer event", async () => {
    await createUnstartedReview();
    const event = readFixture(
      "unassign-reviewer.event.jsonc",
    ) as APIGatewayProxyEvent;
    const expected = readFixture("unassign-reviewer.expected.jsonc");

    const result = await handler(event);

    expect(result.statusCode).toBe(expected.statusCode);
    expect(result.headers).toEqual(expected.headers);
    expect(JSON.parse(result.body)).toEqual(JSON.parse(expected.body));
    expect(await reviewExists(UNSTARTED_ID)).toBe(false);
  });

  it("returns 404 for the UnassignReviewer event when sent by another user", async () => {
    await createUnstartedReview();
    const event = readFixture("unassign-reviewer.event.jsonc");
    event.requestContext.authorizer.claims.sub = IDS.editor2;

    const result = await handler(event as APIGatewayProxyEvent);

    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body)).toEqual({
      error: `Review not found: ${UNSTARTED_ID}`,
    });
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });

  it("returns 400 when the review has been started", async () => {
    const result = await handler(
      buildEvent({
        userID: IDS.editor1,
        pathParameters: { reviewID: IDS.review1 },
      }),
    );

    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body)).toEqual({
      error: "Review already started",
    });
  });

  it("does not put statusCode in the response body", async () => {
    await createUnstartedReview();

    const result = await handler(
      buildEvent({
        userID: IDS.editor1,
        pathParameters: { reviewID: UNSTARTED_ID },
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
    await createUnstartedReview();

    const result = await handler(
      buildEvent({ pathParameters: { reviewID: UNSTARTED_ID } }),
    );

    expect(result.statusCode).toBe(401);
    expect(await reviewExists(UNSTARTED_ID)).toBe(true);
  });
});
