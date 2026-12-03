// Tests for the rubrics_set_status trigger in db/schema/v2.sql
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";

const TEST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/**
 * Inserts a draft rubric owned by designer1 with ID `TEST_ID`
 * @param status - status to try inserting with (the trigger should ignore it)
 */
async function insertRubric(status?: string): Promise<void> {
  await query(
    `INSERT INTO rubrics (id, designer_id, title, high_score_threshold, low_score_threshold, status)
     VALUES ($1::uuid, $2, 'Status Rubric', 40, 25, COALESCE($3, 'draft'))`,
    [TEST_ID, IDS.designer1, status ?? null],
  );
}

/**
 * Returns the status of the rubric with ID `rubricID`
 */
async function getStatus(rubricID: string): Promise<string> {
  const { rows } = await query<{ status: string }>(
    "SELECT status FROM rubrics WHERE id = $1::uuid",
    [rubricID],
  );
  expect(rows).toHaveLength(1);
  return rows[0].status;
}

describeWithDatabase("rubrics status trigger", () => {
  it("existing test data rubrics are published", async () => {
    expect(await getStatus(IDS.rubric1)).toBe("published");
    expect(await getStatus(IDS.rubric2)).toBe("published");
  });

  it("a new rubric without a publication date is a draft", async () => {
    await insertRubric();
    expect(await getStatus(TEST_ID)).toBe("draft");
  });

  it("ignores a status given on insert", async () => {
    await insertRubric("deprecated");
    expect(await getStatus(TEST_ID)).toBe("draft");
  });

  it("ignores a status given on update", async () => {
    await query("UPDATE rubrics SET status = 'draft' WHERE id = $1::uuid", [
      IDS.rubric1,
    ]);
    expect(await getStatus(IDS.rubric1)).toBe("published");
  });

  it("setting a publication date makes the rubric published", async () => {
    await insertRubric();
    await query(
      "UPDATE rubrics SET publication_date = now() WHERE id = $1::uuid",
      [TEST_ID],
    );
    expect(await getStatus(TEST_ID)).toBe("published");
  });

  it("removing the publication date makes the rubric a draft again", async () => {
    await query(
      "UPDATE rubrics SET publication_date = NULL WHERE id = $1::uuid",
      [IDS.rubric1],
    );
    expect(await getStatus(IDS.rubric1)).toBe("draft");
  });

  it("setting a deprecation date makes the rubric deprecated", async () => {
    await query(
      "UPDATE rubrics SET deprecation_date = now() WHERE id = $1::uuid",
      [IDS.rubric1],
    );
    expect(await getStatus(IDS.rubric1)).toBe("deprecated");
  });

  it("setting only replaced_by_id makes the rubric deprecated", async () => {
    // Rubrics deprecated before schema v2 have no deprecation date
    await query(
      "UPDATE rubrics SET replaced_by_id = $1::uuid WHERE id = $2::uuid",
      [IDS.rubric2, IDS.rubric1],
    );
    expect(await getStatus(IDS.rubric1)).toBe("deprecated");
  });

  it("rejects a deprecation date on an unpublished rubric", async () => {
    await insertRubric();
    await expect(
      query("UPDATE rubrics SET deprecation_date = now() WHERE id = $1::uuid", [
        TEST_ID,
      ]),
    ).rejects.toThrow(/rubrics_deprecation_check/);
  });
});
