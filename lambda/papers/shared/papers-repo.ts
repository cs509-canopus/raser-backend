import type { AddPaperInput } from "./validation";
import type { PaperRow, QueryFn } from "./types";

export async function issueExists(
  query: QueryFn,
  issueId: string,
): Promise<boolean> {
  const { rows } = await query("SELECT 1 FROM issues WHERE id = $1", [issueId]);
  return rows.length > 0;
}

// only finds the issue if its journal is owned by userId
export async function journalIdForIssue(
  query: QueryFn,
  issueId: string,
  userId: string,
): Promise<string | null> {
  const { rows } = await query(
    `SELECT i.journal_id
     FROM issues i
     JOIN journals j ON j.id = i.journal_id
     WHERE i.id = $1 AND j.owner_id = $2`,
    [issueId, userId],
  );
  const row = rows[0] as { journal_id: string } | undefined;
  return row?.journal_id ?? null;
}

const PAPER_COLUMNS =
  "id, issue_id, title, is_closed, is_withdrawn, authors, publication_date, paper_url, created_at";

export async function insertPaper(
  query: QueryFn,
  issueId: string,
  input: AddPaperInput,
): Promise<PaperRow> {
  const { rows } = await query(
    `INSERT INTO papers (issue_id, title, authors, publication_date, paper_url)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${PAPER_COLUMNS}`,
    [
      issueId,
      input.title,
      input.authors,
      input.publicationDate,
      input.paperUrl,
    ],
  );
  return rows[0] as unknown as PaperRow;
}

// only finds the paper if its journal is owned by userId
export async function getPaperById(
  query: QueryFn,
  paperId: string,
  userId: string,
): Promise<PaperRow | null> {
  const { rows } = await query(
    `SELECT ${PAPER_COLUMNS} FROM papers
     WHERE id = $1
       AND issue_id IN (
         SELECT i.id FROM issues i
         JOIN journals j ON j.id = i.journal_id
         WHERE j.owner_id = $2
       )`,
    [paperId, userId],
  );
  return (rows[0] as unknown as PaperRow) ?? null;
}

export async function closePaper(
  query: QueryFn,
  paperId: string,
): Promise<PaperRow | null> {
  const { rows } = await query(
    `UPDATE papers SET is_closed = true WHERE id = $1 RETURNING ${PAPER_COLUMNS}`,
    [paperId],
  );
  return (rows[0] as unknown as PaperRow) ?? null;
}

export async function withdrawPaper(
  query: QueryFn,
  paperId: string,
): Promise<PaperRow | null> {
  const { rows } = await query(
    `UPDATE papers SET is_withdrawn = true WHERE id = $1 RETURNING ${PAPER_COLUMNS}`,
    [paperId],
  );
  return (rows[0] as unknown as PaperRow) ?? null;
}

export type ReviewStatus = "not-started" | "in-progress" | "completed";

export interface ReviewSummary {
  reviewID: string;
  reviewerName: string | null;
  rubricID: string;
  rubricTitle: string;
  deadline: string | null;
  status: ReviewStatus;
}

export interface PaperViewInfo {
  journalId: string;
  issueId: string;
  title: string;
  isClosed: boolean;
  isWithdrawn: boolean;
  authors: string[];
  publicationDate: string | null;
  paperUrl: string | null;
  reviews: ReviewSummary[];
}

// only finds the paper if its journal is owned by userId
export async function getPaperViewInfo(
  query: QueryFn,
  paperId: string,
  userId: string,
): Promise<PaperViewInfo | null> {
  // return date as YYYY-MM-DD string
  const { rows } = await query(
    `SELECT j.id AS journal_id, i.id AS issue_id, p.title, p.is_closed, p.is_withdrawn, p.authors,
            to_char(p.publication_date, 'YYYY-MM-DD') AS publication_date,
            p.paper_url
     FROM papers p
     JOIN issues i ON i.id = p.issue_id
     JOIN journals j ON j.id = i.journal_id
     WHERE p.id = $1 AND j.owner_id = $2`,
    [paperId, userId],
  );
  const row = rows[0] as
    | {
        journal_id: string;
        issue_id: string;
        title: string;
        is_closed: boolean;
        is_withdrawn: boolean;
        authors: string[];
        publication_date: string | null;
        paper_url: string | null;
      }
    | undefined;
  if (!row) return null;

  // A review is in progress once any answer has a score or reasoning (the same rule
  // DeleteReview uses to decide if a review has been started). Deadline is returned
  // as a YYYY-MM-DD string. Ordered by creation so the list order is stable.
  const reviewsResult = await query(
    `SELECT r.id, r.reviewer_name, r.rubric_id, ru.title AS rubric_title,
            to_char(r.due_date, 'YYYY-MM-DD') AS deadline,
            CASE
              WHEN r.completed THEN 'completed'
              WHEN EXISTS (
                SELECT 1 FROM rubric_answers a
                WHERE a.review_id = r.id
                  AND (a.score IS NOT NULL OR a.reasoning IS NOT NULL)
              ) THEN 'in-progress'
              ELSE 'not-started'
            END AS status
     FROM reviews r
     JOIN rubrics ru ON ru.id = r.rubric_id
     WHERE r.paper_id = $1
     ORDER BY r.created_at ASC, r.id ASC`,
    [paperId],
  );
  const reviews: ReviewSummary[] = reviewsResult.rows.map((r) => {
    const reviewRow = r as {
      id: string;
      reviewer_name: string | null;
      rubric_id: string;
      rubric_title: string;
      deadline: string | null;
      status: ReviewStatus;
    };
    return {
      reviewID: reviewRow.id,
      reviewerName: reviewRow.reviewer_name,
      rubricID: reviewRow.rubric_id,
      rubricTitle: reviewRow.rubric_title,
      deadline: reviewRow.deadline,
      status: reviewRow.status,
    };
  });

  return {
    journalId: row.journal_id,
    issueId: row.issue_id,
    title: row.title,
    isClosed: row.is_closed,
    isWithdrawn: row.is_withdrawn,
    authors: row.authors,
    publicationDate: row.publication_date,
    paperUrl: row.paper_url,
    reviews,
  };
}

export async function hasIncompleteReview(
  query: QueryFn,
  paperId: string,
): Promise<boolean> {
  const { rows } = await query(
    "SELECT 1 FROM reviews WHERE paper_id = $1 AND completed = false LIMIT 1",
    [paperId],
  );
  return rows.length > 0;
}

export async function hasAnyReview(
  query: QueryFn,
  paperId: string,
): Promise<boolean> {
  const { rows } = await query(
    "SELECT 1 FROM reviews WHERE paper_id = $1 LIMIT 1",
    [paperId],
  );
  return rows.length > 0;
}
