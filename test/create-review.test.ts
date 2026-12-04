import { createReview, handler } from "../lambda/reviews/create-review";
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { readFileSync } from "fs";
import { join } from "path";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    expect(result.pin.length).toBeGreaterThan(0);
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

    expect(result).toMatchObject({ statusCode: 404, error: "Paper not found" });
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
      error: "Rubric not found",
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
    const result = await handler(event);
    expect(result.statusCode).toBe(expected.statusCode);
    expect(JSON.parse(result.body)).toMatchObject(JSON.parse(expected.body));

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
