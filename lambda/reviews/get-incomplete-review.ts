import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
} from "aws-lambda";
import { query } from "../db";
import { getUserID } from "../auth";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  reviewID: z.uuid(),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const pathParams = event.pathParameters ?? {};

  const { result: validatedPath, errors: pathErrors } =
    validate(pathSchema, pathParams);

  if (pathErrors) {
    return buildResponse(400, {
      error: "Input error",
      pathErrors,
    });
  }

  const userID = getUserID(event);

  if (!userID) {
    return buildResponse(401, {
      error: "Unauthorized",
    });
  }

  const result = await getIncompleteReview({
    userID,
    reviewID: validatedPath.reviewID,
  });

  const { statusCode, ...body } = result;

  return buildResponse(statusCode, body);
};

export interface GetIncompleteReviewArgs {
  userID: string;
  reviewID: string;
}

export interface IncompleteReviewAnswer {
  questionSection: number;
  questionIndex: number;
  score: number | null;
  reasoning: string | null;
}

export interface IncompleteReviewQuestion {
  section: number;
  index: number;
  question: string | null;
  scoreExplanations: string[];
}

export interface GetIncompleteReviewResult {
  statusCode: number;
  reviewID: string;
  rubricID: string;
  paperID: string;
  paperTitle: string;
  rubric: {
    title: string;
    questions: IncompleteReviewQuestion[];
  };
  answers: IncompleteReviewAnswer[];
  completed: boolean;
}

export interface GetIncompleteReviewError {
  statusCode: number;
  error: string;
}

interface ReviewRow {
  id: string;
  rubric_id: string;
  paper_id: string;
  paper_title: string;
  rubric_title: string;
  completed: boolean;
}

interface QuestionRow {
  section: number;
  index: number;
  question: string | null;
  score_explanations: string | null;
}

interface AnswerRow {
  rubric_question_section: number;
  rubric_question_index: number;
  score: string | null;
  reasoning: string | null;
}

function parseScoreExplanations(
  value: string | null,
): string[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);

    if (Array.isArray(parsed)) {
      return parsed.map(String);
    }
  } catch {

  }

  return value.split("\n").filter(Boolean);
}

export async function getIncompleteReview(
  args: GetIncompleteReviewArgs,
): Promise<
  GetIncompleteReviewResult | GetIncompleteReviewError
> {
  try {
    // Retrieve the review and verify journal ownership.
    const reviewResult = await query<ReviewRow>(
      `SELECT
         reviews.id,
         reviews.rubric_id,
         reviews.paper_id,
         papers.title AS paper_title,
         rubrics.title AS rubric_title,
         reviews.completed
       FROM reviews
       JOIN papers
         ON reviews.paper_id = papers.id
       JOIN issues
         ON papers.issue_id = issues.id
       JOIN journals
         ON issues.journal_id = journals.id
       JOIN rubrics
         ON reviews.rubric_id = rubrics.id
       WHERE journals.owner_id = $1
         AND reviews.id = $2::uuid`,
      [args.userID, args.reviewID],
    );

    if (reviewResult.rowCount === 0) {
      return {
        statusCode: 404,
        error: "Review not found",
      };
    }

    const review = reviewResult.rows[0];

    // This is only for work in progres reviews
    if (review.completed) {
      return {
        statusCode: 400,
        error: "Review is already complete",
      };
    }

    // Retrieve all questions belonging to the rubric.
    const questionsResult = await query<QuestionRow>(
      `SELECT
         section,
         index,
         question,
         score_explanations
       FROM rubric_questions
       WHERE rubric_id = $1::uuid
       ORDER BY section ASC, index ASC`,
      [review.rubric_id],
    );

    // Retrieve any answers already saved by the reviewer.
    const answersResult = await query<AnswerRow>(
      `SELECT
         rubric_question_section,
         rubric_question_index,
         score,
         reasoning
       FROM rubric_answers
       WHERE review_id = $1::uuid
       ORDER BY
         rubric_question_section ASC,
         rubric_question_index ASC`,
      [args.reviewID],
    );

    return {
      statusCode: 200,
      reviewID: review.id,
      rubricID: review.rubric_id,
      paperID: review.paper_id,
      paperTitle: review.paper_title,

      rubric: {
        title: review.rubric_title,
        questions: questionsResult.rows.map((row) => ({
          section: row.section,
          index: row.index,
          question: row.question,
          scoreExplanations: parseScoreExplanations(
            row.score_explanations,
          ),
        })),
      },

      answers: answersResult.rows.map((answer) => ({
        questionSection: answer.rubric_question_section,
        questionIndex: answer.rubric_question_index,
        score:
          answer.score !== null
            ? Number(answer.score)
            : null,
        reasoning: answer.reasoning,
      })),

      completed: review.completed,
    };
  } catch (err) {
    console.error("getIncompleteReview failed", err);

    return {
      statusCode: 500,
      error: "Failed to get incomplete review",
    };
  }
}
