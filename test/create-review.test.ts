import { createReview, handler } from "../lambda/reviews/create-review";
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { readFileSync } from "fs";
import { join } from "path";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A valid UUID that matches no row in the test data */
const NONEXISTENT_ID = "99999999-0000-4000-8000-000000000000";

/**
 * Returns the number of reviews on the paper with ID `paperID`
 */
async function countReviews(paperID: string): Promise<number> {
  const { rows } = await query(
    "SELECT count(*)::int AS count FROM reviews WHERE paper_id = $1::uuid",
    [paperID],
  );
  return rows[0].count;
}

/**
 * Returns the reviews row with ID `reviewID`
 */
async function getReview(reviewID: string) {
  const { rows } = await query("SELECT * FROM reviews WHERE id = $1::uuid", [
    reviewID,
  ]);
  expect(rows).toHaveLength(1);
  return rows[0];
}

/**
 * Inserts a new unpublished rubric owned by `designerID` and returns its ID.
 */
async function createUnpublishedRubric(designerID: string): Promise<string> {
  const testID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const { rows } = await query(
    `INSERT INTO rubrics (id, designer_id, title, high_score_threshold, low_score_threshold, publication_date)
     VALUES ($1::uuid, $2::uuid, 'Unpublished Rubric', 40, 25, NULL) RETURNING *`,
    [testID, designerID],
  );
  expect(rows).toHaveLength(1);
  return testID;
}

/**
 * Makes editor1 a rubric designer too, so they can own both a paper and a rubric
 */
async function makeEditor1RubricDesigner(): Promise<void> {
  await query("INSERT INTO rubric_designers (id) VALUES ($1::uuid)", [
    IDS.editor1,
  ]);
}

/**
 * Marks the paper with ID `paperID` as closed
 */
async function closePaper(paperID: string): Promise<void> {
  const { rowCount } = await query(
    "UPDATE papers SET is_closed = true WHERE id = $1::uuid",
    [paperID],
  );
  expect(rowCount).toBe(1);
}

describeWithDatabase("createReview", () => {
  it("creates a review on an owned paper with a published rubric", async () => {
    const deadline = new Date("2027-01-15");
    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline,
      reviewerName: "Jordan Reviewer",
      reviewerEmail: "jordan@example.com",
    });

    // Check return value
    if ("error" in result) throw new Error(result.error);
    expect(result.statusCode).toBe(201);
    expect(result.reviewID).toMatch(UUID_REGEX);
    expect(result.rubricID).toBe(IDS.rubric1);
    expect(new Date(result.deadline).getTime()).toBe(deadline.getTime());
    expect(typeof result.pin).toBe("string");
    expect(result.pin.length).toBe(6);
    expect(result.reviewerName).toBe("Jordan Reviewer");
    expect(result.reviewerEmail).toBe("jordan@example.com");

    // Check the row in the database
    const row = await getReview(result.reviewID);
    expect(row.paper_id).toBe(IDS.journal1Issue1Paper2);
    expect(row.rubric_id).toBe(IDS.rubric1);
    expect(row.reviewer_name).toBe("Jordan Reviewer");
    expect(row.reviewer_email).toBe("jordan@example.com");
    expect(row.pin).toBe(result.pin);
    expect(row.completed).toBe(false);
    expect(new Date(row.due_date).getTime()).toBe(deadline.getTime());

    // Make sure exactly one review was created on the paper
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(1);
  });

  it("fails when the user does not own the paper", async () => {
    // journal1's paper is owned by editor1, not editor2
    const result = await createReview({
      userID: IDS.editor2,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 404,
      error: `Paper not found: ${IDS.journal1Issue1Paper2}`,
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("fails when the rubric is unpublished and not owned by the user", async () => {
    const unpublishedID = await createUnpublishedRubric(IDS.designer1);

    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: unpublishedID,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 404,
      error: `Rubric not found: ${unpublishedID}`,
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("fails when the rubric is unpublished and owned by the user", async () => {
    await makeEditor1RubricDesigner();
    const unpublishedID = await createUnpublishedRubric(IDS.editor1);

    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: unpublishedID,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 400,
      error: "Rubric must be published",
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("fails when the paper does not exist", async () => {
    const result = await createReview({
      userID: IDS.editor1,
      paperID: NONEXISTENT_ID,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 404,
      error: `Paper not found: ${NONEXISTENT_ID}`,
    });
    expect(await countReviews(NONEXISTENT_ID)).toBe(0);
  });

  it("fails when the rubric does not exist", async () => {
    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: NONEXISTENT_ID,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 404,
      error: `Rubric not found: ${NONEXISTENT_ID}`,
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("gives two reviews on the same paper different IDs", async () => {
    const args = {
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
      reviewerName: "Jordan Reviewer",
      reviewerEmail: "jordan@example.com",
    };
    const first = await createReview(args);
    const second = await createReview({
      ...args,
      reviewerName: "Taylor Reviewer",
      reviewerEmail: "taylor@example.com",
    });

    if ("error" in first) throw new Error(first.error);
    if ("error" in second) throw new Error(second.error);
    expect(first.reviewID).not.toBe(second.reviewID);

    // Make sure both reviews were stored
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(2);
  });

  it("fails when the rubric is deprecated", async () => {
    // Deprecate rubric1 directly in the database (replaced by rubric2)
    await query(
      "UPDATE rubrics SET replaced_by_id = $1::uuid WHERE id = $2::uuid",
      [IDS.rubric2, IDS.rubric1],
    );

    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 400,
      error: "Rubric is deprecated",
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("fails when the paper is closed", async () => {
    await closePaper(IDS.journal1Issue1Paper2);

    const result = await createReview({
      userID: IDS.editor1,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 400,
      error: "Paper is closed",
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it("returns not found instead of closed when the user does not own the closed paper", async () => {
    // journal1's paper is owned by editor1, not editor2
    await closePaper(IDS.journal1Issue1Paper2);

    const result = await createReview({
      userID: IDS.editor2,
      paperID: IDS.journal1Issue1Paper2,
      rubricID: IDS.rubric1,
      deadline: new Date("2027-01-15"),
    });

    expect(result).toMatchObject({
      statusCode: 404,
      error: `Paper not found: ${IDS.journal1Issue1Paper2}`,
    });
    expect(await countReviews(IDS.journal1Issue1Paper2)).toBe(0);
  });

  it.each([
    {
      field: "reviewerName",
      reviewerName: "Jordan Reviewer",
      reviewerEmail: undefined,
    },
    {
      field: "reviewerEmail",
      reviewerName: undefined,
      reviewerEmail: "jordan@example.com",
    },
  ])(
    "creates a review when only $field is given",
    async ({ reviewerName, reviewerEmail }) => {
      const result = await createReview({
        userID: IDS.editor1,
        paperID: IDS.journal1Issue1Paper2,
        rubricID: IDS.rubric1,
        deadline: new Date("2027-01-15"),
        reviewerName,
        reviewerEmail,
      });

      // Check return value: the missing field comes back as null
      if ("error" in result) throw new Error(result.error);
      expect(result.statusCode).toBe(201);
      expect(result.reviewerName).toBe(reviewerName ?? null);
      expect(result.reviewerEmail).toBe(reviewerEmail ?? null);

      // Check the row in the database: the missing field is stored as NULL
      const row = await getReview(result.reviewID);
      expect(row.reviewer_name).toBe(reviewerName ?? null);
      expect(row.reviewer_email).toBe(reviewerEmail ?? null);
    },
  );

  it("creates a review with the handler", async () => {
    // Parse event JSON
    const event = JSON.parse(
      readFileSync(
        join(__dirname, "events", "CreateReview", "create-review.event.jsonc"),
        "utf-8",
      ),
    );

    // Parse response JSON
    const expected = JSON.parse(
      readFileSync(
        join(
          __dirname,
          "events",
          "CreateReview",
          "create-review.expected.jsonc",
        ),
        "utf-8",
      ),
    );

    // Validate response status and body
    // (reviewID and pin are random, so they are checked separately)
    const result = await handler(event);
    expect(result.statusCode).toBe(expected.statusCode);
    const { reviewID, pin, ...rest } = JSON.parse(result.body);
    expect(rest).toStrictEqual(JSON.parse(expected.body));
    expect(reviewID).toMatch(UUID_REGEX);
    expect(pin).toMatch(/^\d{6}$/);

    // Make sure the review was actually created
    const body = JSON.parse(event.body);
    const { rows } = await query(
      "SELECT * FROM reviews WHERE paper_id = $1::uuid",
      [event.pathParameters.paperID],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].rubric_id).toBe(body.rubricID);
    expect(rows[0].reviewer_name).toBe(body.reviewerName);
    expect(rows[0].reviewer_email).toBe(body.reviewerEmail);
  });
});
