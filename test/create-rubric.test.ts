import { createRubric, handler } from "../lambda/rubrics/create-rubric";
import { query, withTransaction } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { buildEvent, NON_UUID_USER_ID } from "./helpers/events";
import { readFileSync } from "fs";
import { join } from "path";

// withTransaction runs the real implementation unless a test overrides it
jest.mock("../lambda/db", () => {
  const actual = jest.requireActual("../lambda/db");
  return { ...actual, withTransaction: jest.fn(actual.withTransaction) };
});
const mockWithTransaction = jest.mocked(withTransaction);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const validBody = {
  name: "Test Rubric",
  highQualityThreshold: 40,
  lowQualityThreshold: 25,
};

/**
 * Returns the number of rubrics in the database
 */
async function countRubrics(): Promise<number> {
  const { rows } = await query("SELECT COUNT(*)::int AS count FROM rubrics");
  return rows[0].count;
}

/**
 * Returns the rubric row with ID `rubricID`
 */
async function getRubric(rubricID: string) {
  const { rows } = await query(
    `SELECT designer_id, title, high_score_threshold, low_score_threshold,
            publication_date, replaced_by_id
     FROM rubrics
     WHERE id = $1::uuid`,
    [rubricID],
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

/**
 * Calls the handler with `body` as designer1 and expects a 400 input error on `field`.
 * Also makes sure no rubric was created.
 */
async function expectInputError(body: object, field: string) {
  const rubricCount = await countRubrics();

  const result = await handler(buildEvent({ userID: IDS.designer1, body }));

  expect(result.statusCode).toBe(400);
  expect(JSON.parse(result.body)).toMatchObject({
    error: "Input error",
    bodyErrors: expect.arrayContaining([expect.objectContaining({ field })]),
  });

  // Make sure no rubric was created
  expect(await countRubrics()).toBe(rubricCount);
  return JSON.parse(result.body);
}

describeWithDatabase("createRubric", () => {
  it("should successfully create a rubric", async () => {
    const result = await createRubric({
      title: "Test Rubric",
      designer: IDS.designer1,
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
    });
    if ("error" in result) throw new Error(result.error);

    // Check return value
    expect(result.rubricID).toMatch(UUID_REGEX);
    expect(result).toMatchObject({
      title: "Test Rubric",
      questions: [],
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
      score: 0,
      publicationDate: null,
      deprecationDate: null,
      status: "draft",
    });

    // Make sure the rubric has no questions in the database
    const { rows } = await query(
      "SELECT * FROM rubric_questions WHERE rubric_id = $1::uuid",
      [result.rubricID],
    );
    expect(rows).toHaveLength(0);
  });

  it("should pass the correct values to the database", async () => {
    const rubricCount = await countRubrics();

    const result = await createRubric({
      title: "Test Rubric",
      designer: IDS.designer1,
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
    });
    if ("error" in result) throw new Error(result.error);

    // Make sure exactly one rubric was inserted with the given values
    expect(await countRubrics()).toBe(rubricCount + 1);
    expect(await getRubric(result.rubricID)).toEqual({
      designer_id: IDS.designer1,
      title: "Test Rubric",
      high_score_threshold: 40,
      low_score_threshold: 25,
      publication_date: null,
      replaced_by_id: null,
    });
  });

  it("should return an error if the rubric was not created", async () => {
    const rubricCount = await countRubrics();

    // low > high violates the rubrics_threshold_check constraint
    const result = await createRubric({
      title: "Test Rubric",
      designer: IDS.designer1,
      highQualityThreshold: 25,
      lowQualityThreshold: 40,
    });

    expect(result).toHaveProperty("error");
    expect((result as { error: string }).error).toMatch(
      /^Failed to create rubric/,
    );

    // Make sure no rubric was created
    expect(await countRubrics()).toBe(rubricCount);
  });

  it("should allow two rubrics with the same name", async () => {
    // rubric1's title, owned by designer1
    const { title } = await getRubric(IDS.rubric1);

    const result = await createRubric({
      title,
      designer: IDS.designer1,
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
    });
    if ("error" in result) throw new Error(result.error);

    // Make sure a separate rubric was created with the same title
    expect(result.rubricID).not.toBe(IDS.rubric1);
    expect((await getRubric(result.rubricID)).title).toBe(title);
  });

  it("should return an error if the database query fails", async () => {
    const rubricCount = await countRubrics();

    // Make the transaction fail
    mockWithTransaction.mockRejectedValueOnce(new Error("database is down"));

    const result = await createRubric({
      title: "Test Rubric",
      designer: IDS.designer1,
      highQualityThreshold: 40,
      lowQualityThreshold: 25,
    });

    expect(result).toHaveProperty("error");
    expect((result as { error: string }).error).toMatch(
      /^Failed to create rubric/,
    );

    // Make sure no rubric was created
    expect(await countRubrics()).toBe(rubricCount);
  });
});

describeWithDatabase("createRubric handler", () => {
  it("should return 201 when a rubric is successfully created", async () => {
    // Parse event JSON
    const event = JSON.parse(
      readFileSync(
        join(__dirname, "events", "CreateRubric", "create-rubric.event.jsonc"),
        "utf-8",
      ),
    );

    // Parse response JSON
    const expected = JSON.parse(
      readFileSync(
        join(
          __dirname,
          "events",
          "CreateRubric",
          "create-rubric.expected.jsonc",
        ),
        "utf-8",
      ),
    );

    // Validate response status and body
    // (the new rubricID is generated, so it is checked separately)
    const result = await handler(event);
    expect(result.statusCode).toBe(expected.statusCode);
    const body = JSON.parse(result.body);
    expect(body).toMatchObject(JSON.parse(expected.body));
    expect(body.rubricID).toMatch(UUID_REGEX);

    // Make sure the rubric was actually created, owned by the logged-in user
    const eventBody = JSON.parse(event.body);
    expect(await getRubric(body.rubricID)).toMatchObject({
      designer_id: event.requestContext.authorizer.claims.sub,
      title: eventBody.name,
      high_score_threshold: eventBody.highQualityThreshold,
      low_score_threshold: eventBody.lowQualityThreshold,
    });
  });

  it("should return 400 if the name is missing", async () => {
    await expectInputError(
      { highQualityThreshold: 40, lowQualityThreshold: 25 },
      "name",
    );
  });

  it("should return 400 if the high quality threshold is missing", async () => {
    await expectInputError(
      { name: "Test Rubric", lowQualityThreshold: 25 },
      "highQualityThreshold",
    );
  });

  it("should return 400 if the low quality threshold is missing", async () => {
    await expectInputError(
      { name: "Test Rubric", highQualityThreshold: 40 },
      "lowQualityThreshold",
    );
  });

  it("should return 400 if the name is empty", async () => {
    await expectInputError({ ...validBody, name: "   " }, "name");
  });

  it("should return 400 if the name is not a string", async () => {
    await expectInputError({ ...validBody, name: 123 }, "name");
  });

  it("should return 400 if thresholds are not numbers", async () => {
    await expectInputError(
      { ...validBody, highQualityThreshold: "40" },
      "highQualityThreshold",
    );
  });

  it("should return 400 if thresholds are not finite numbers", async () => {
    // null fails the number type check
    await expectInputError(
      { ...validBody, highQualityThreshold: null },
      "highQualityThreshold",
    );
  });

  it("should return 400 if thresholds are below 0", async () => {
    await expectInputError(
      { ...validBody, lowQualityThreshold: -1 },
      "lowQualityThreshold",
    );
  });

  it("should allow thresholds above 100", async () => {
    const result = await handler(
      buildEvent({
        userID: IDS.designer1,
        body: { ...validBody, highQualityThreshold: 101 },
      }),
    );

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body);
    expect((await getRubric(body.rubricID)).high_score_threshold).toBe(101);
  });

  it("should return 400 if the low threshold equals the high threshold", async () => {
    const body = await expectInputError(
      { ...validBody, lowQualityThreshold: 40, highQualityThreshold: 40 },
      "highQualityThreshold",
    );
    expect(body.bodyErrors).toContainEqual({
      field: "highQualityThreshold",
      message: "highQualityThreshold must be greater than lowQualityThreshold",
    });
  });

  it("should return 400 if the low threshold is greater than the high threshold", async () => {
    const body = await expectInputError(
      { ...validBody, lowQualityThreshold: 45, highQualityThreshold: 40 },
      "highQualityThreshold",
    );
    expect(body.bodyErrors).toContainEqual({
      field: "highQualityThreshold",
      message: "highQualityThreshold must be greater than lowQualityThreshold",
    });
  });

  it("should trim whitespace from the rubric name", async () => {
    const result = await handler(
      buildEvent({
        userID: IDS.designer1,
        body: { ...validBody, name: "  Test Rubric  " },
      }),
    );

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body);
    expect(body.title).toBe("Test Rubric");
    expect((await getRubric(body.rubricID)).title).toBe("Test Rubric");
  });

  it("should create a rubric for a user whose ID is not a UUID", async () => {
    const result = await handler(
      buildEvent({ userID: NON_UUID_USER_ID, body: validBody }),
    );

    expect(result.statusCode).toBe(201);
    const body = JSON.parse(result.body);
    expect(body.designerID).toBe(NON_UUID_USER_ID);
    expect((await getRubric(body.rubricID)).designer_id).toBe(NON_UUID_USER_ID);
  });

  it("should return 400 if rubric creation fails", async () => {
    const rubricCount = await countRubrics();

    // Make the transaction fail
    mockWithTransaction.mockRejectedValueOnce(new Error("database is down"));

    const result = await handler(
      buildEvent({ userID: IDS.designer1, body: validBody }),
    );

    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error).toMatch(/^Failed to create rubric/);
    expect(await countRubrics()).toBe(rubricCount);
  });
});
