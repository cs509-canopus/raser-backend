import {
  editRubric,
  EditRubricError,
  handler,
} from "../lambda/rubrics/edit-rubric";
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { buildEvent } from "./helpers/events";
import { readFileSync } from "fs";
import { join } from "path";

// rubric1 (owned by designer1) in the test data
const RUBRIC1 = {
  title: "In Vitro Plant Culture Rubric",
  lowQualityThreshold: 25,
  highQualityThreshold: 40,
};

/**
 * Returns the editable fields of the rubric with ID `rubricID`
 */
async function getRubric(rubricID: string) {
  const { rows } = await query(
    `SELECT title, low_score_threshold, high_score_threshold
     FROM rubrics
     WHERE id = $1::uuid`,
    [rubricID],
  );
  expect(rows).toHaveLength(1);
  return {
    title: rows[0].title,
    lowQualityThreshold: rows[0].low_score_threshold,
    highQualityThreshold: rows[0].high_score_threshold,
  };
}

/**
 * Makes sure rubric1 still has its original values
 */
async function expectRubric1Unchanged() {
  expect(await getRubric(IDS.rubric1)).toEqual(RUBRIC1);
}

/**
 * Calls the handler as designer1 on rubric1 with `body` and expects a 400 input error
 * on `field`. Also makes sure rubric1 was not changed.
 */
async function expectInputError(body: object, field: string) {
  const result = await handler(
    buildEvent({
      userID: IDS.designer1,
      pathParameters: { rubricID: IDS.rubric1 },
      body,
    }),
  );

  expect(result.statusCode).toBe(400);
  expect(JSON.parse(result.body)).toMatchObject({
    error: "Input error",
    bodyErrors: expect.arrayContaining([expect.objectContaining({ field })]),
  });

  await expectRubric1Unchanged();
}

describeWithDatabase("editRubric", () => {
  it("should successfully update all rubric fields", async () => {
    // Parse event JSON
    const event = JSON.parse(
      readFileSync(
        join(__dirname, "events", "EditRubric", "edit-rubric.event.jsonc"),
        "utf-8",
      ),
    );

    // Parse response JSON
    const expected = JSON.parse(
      readFileSync(
        join(__dirname, "events", "EditRubric", "edit-rubric.expected.jsonc"),
        "utf-8",
      ),
    );

    // Validate response
    const result = await handler(event);
    expect(result.statusCode).toBe(expected.statusCode);
    expect(result.headers).toEqual(expected.headers);
    expect(JSON.parse(result.body)).toEqual(JSON.parse(expected.body));

    // Make sure the rubric was actually updated
    const eventBody = JSON.parse(event.body);
    expect(await getRubric(event.pathParameters.rubricID)).toEqual({
      title: eventBody.name,
      lowQualityThreshold: eventBody.lowQualityThreshold,
      highQualityThreshold: eventBody.highQualityThreshold,
    });
  });

  it("should successfully update only the rubric name", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      title: "Updated Test Rubric",
    });

    const expected = { ...RUBRIC1, title: "Updated Test Rubric" };
    expect(result).toEqual({ id: IDS.rubric1, ...expected });
    expect(await getRubric(IDS.rubric1)).toEqual(expected);
  });

  it("should successfully update only the low quality threshold", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      lowQualityThreshold: 30,
    });

    const expected = { ...RUBRIC1, lowQualityThreshold: 30 };
    expect(result).toEqual({ id: IDS.rubric1, ...expected });
    expect(await getRubric(IDS.rubric1)).toEqual(expected);
  });

  it("should successfully update only the high quality threshold", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      highQualityThreshold: 45,
    });

    const expected = { ...RUBRIC1, highQualityThreshold: 45 };
    expect(result).toEqual({ id: IDS.rubric1, ...expected });
    expect(await getRubric(IDS.rubric1)).toEqual(expected);
  });

  it("should return an error if no fields are provided", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
    });

    expect(result).toEqual({ error: "No fields provided to update" });
    await expectRubric1Unchanged();
  });

  it("should return an error if the title of the rubric is empty", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      title: "   ",
    });

    expect(result).toEqual({ error: "title cannot be empty" });
    await expectRubric1Unchanged();
  });

  it("should return an error if the low quality threshold is below 0", async () => {
    // Negative thresholds are rejected by the handler's input validation
    await expectInputError({ lowQualityThreshold: -1 }, "lowQualityThreshold");
  });

  it("should allow the low quality threshold to be above 100", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      lowQualityThreshold: 101,
      highQualityThreshold: 200,
    });

    const expected = {
      ...RUBRIC1,
      lowQualityThreshold: 101,
      highQualityThreshold: 200,
    };
    expect(result).toEqual({ id: IDS.rubric1, ...expected });
    expect(await getRubric(IDS.rubric1)).toEqual(expected);
  });

  it("should return an error if the high quality threshold is below 0", async () => {
    // Negative thresholds are rejected by the handler's input validation
    await expectInputError(
      { highQualityThreshold: -1 },
      "highQualityThreshold",
    );
  });

  it("should allow the high quality threshold to be above 100", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      highQualityThreshold: 101,
    });

    const expected = { ...RUBRIC1, highQualityThreshold: 101 };
    expect(result).toEqual({ id: IDS.rubric1, ...expected });
    expect(await getRubric(IDS.rubric1)).toEqual(expected);
  });

  it("should return an error if the low threshold equals the high threshold", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      lowQualityThreshold: 30,
      highQualityThreshold: 30,
    });

    expect(result).toEqual({
      error: "lowQualityThreshold must be lower than highQualityThreshold",
    });
    await expectRubric1Unchanged();
  });

  it("should return an error if the low threshold is greater than the high threshold", async () => {
    const result = await editRubric({
      userID: IDS.designer1,
      id: IDS.rubric1,
      lowQualityThreshold: 45,
      highQualityThreshold: 30,
    });

    expect(result).toEqual({
      error: "lowQualityThreshold must be lower than highQualityThreshold",
    });
    await expectRubric1Unchanged();
  });

  it("should return an error if the rubric does not exist", async () => {
    const invalidRubricID = IDS.userf; // all f's
    const result = await editRubric({
      userID: IDS.designer1,
      id: invalidRubricID,
      title: "Updated Test Rubric",
    });

    expect(result).toEqual({
      error: `Could not find rubric with ID ${invalidRubricID}`,
    });
  });

  it("should return an error if the database query fails", async () => {
    // An invalid UUID makes the query fail
    const result = await editRubric({
      userID: IDS.designer1,
      id: "not-a-uuid",
      title: "Updated Test Rubric",
    });

    expect((result as EditRubricError).error).toBe("Failed to edit rubric");
    await expectRubric1Unchanged();
  });
});
