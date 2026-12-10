import { getIssue, handler } from "../lambda/issues/get-issue";
import { describeWithDatabase, IDS } from "./db/describe-with-database";
import { buildEvent } from "./helpers/events";
import { query } from "../lambda/db";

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

/**
 * Checks that `papers` is exactly `[{ id }, ...]` for the given paper IDs, in any order
 */
function expectPapers(papers: unknown[], paperIDs: string[]): void {
  expect(papers).toHaveLength(paperIDs.length);
  expect(papers).toEqual(
    expect.arrayContaining(paperIDs.map((id) => ({ id }))),
  );
}

describeWithDatabase("getIssue", () => {
  it("returns the issue to the owner of its journal", async () => {
    const result = await getIssue({
      userID: IDS.editor1,
      issueID: IDS.journal1Issue1,
    });
    if ("error" in result) throw new Error(result.error);

    expect(result).toMatchObject({
      journalID: IDS.journal1,
      issueID: IDS.journal1Issue1,
      volumeNumber: 1,
      issueNumber: 1,
    });
    expect(result.papers).toHaveLength(2);
  });

  it("returns the IDs of all papers in the issue", async () => {
    const result = await getIssue({
      userID: IDS.editor1,
      issueID: IDS.journal1Issue1,
    });
    if ("error" in result) throw new Error(result.error);

    expectPapers(result.papers, [
      IDS.journal1Issue1Paper1,
      IDS.journal1Issue1Paper2,
    ]);
  });

  it("includes closed papers in the list of paper IDs", async () => {
    await closePaper(IDS.journal1Issue1Paper2);

    const result = await getIssue({
      userID: IDS.editor1,
      issueID: IDS.journal1Issue1,
    });
    if ("error" in result) throw new Error(result.error);

    expectPapers(result.papers, [
      IDS.journal1Issue1Paper1,
      IDS.journal1Issue1Paper2,
    ]);
  });

  it("includes papers when every paper in the issue is closed", async () => {
    await closePaper(IDS.journal1Issue1Paper1);
    await closePaper(IDS.journal1Issue1Paper2);

    const result = await getIssue({
      userID: IDS.editor1,
      issueID: IDS.journal1Issue1,
    });
    if ("error" in result) throw new Error(result.error);

    expectPapers(result.papers, [
      IDS.journal1Issue1Paper1,
      IDS.journal1Issue1Paper2,
    ]);
  });

  it("returns an empty list of paper IDs for an issue with no papers", async () => {
    const result = await getIssue({
      userID: IDS.editor1,
      issueID: IDS.journal1Issue2,
    });
    if ("error" in result) throw new Error(result.error);

    expect(result.papers).toStrictEqual([]);
  });

  it("fails when the issue's journal belongs to another user", async () => {
    const result = await getIssue({
      userID: IDS.editor2,
      issueID: IDS.journal1Issue1,
    });
    expect(result).toHaveProperty("error");
  });

  it("handler returns 401 without a logged-in user", async () => {
    const result = await handler(
      buildEvent({ pathParameters: { issueID: IDS.journal1Issue1 } }),
    );
    expect(result.statusCode).toBe(401);
  });
});
