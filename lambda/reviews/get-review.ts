import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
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
  // Extract and validate path params
  const pathParams = event.pathParameters ?? {};
  const { result: validatedPath, errors: pathErrors } = validate(
    pathSchema,
    pathParams,
  );

  // Return 400 early on input error
  if (pathErrors) {
    return buildResponse(400, {
      error: "Input error",
      pathErrors,
    });
  }

  const userID = getUserID(event);
  if (!userID) {
    return buildResponse(401, { error: "Unauthorized" });
  }

  const result = await getReview({
    userID,
    reviewID: validatedPath.reviewID,
  });

  // Build response object
  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export interface GetReviewArgs {
  userID: string;
  reviewID: string;
}

export interface GetReviewResult {
  statusCode: number;
  reviewID: string;
  rubricID: string;
  paperID: string;
  deadline: Date | null;
  createdAt: Date;
  answers: {
    questionSection: number;
    questionIndex: number;
    score: number | null;
    reasoning: string | null;
  }[];
  totalScore: number | null;
  reviewerName: string | null;
  reviewerEmail: string | null;
}

export interface GetReviewError {
  statusCode: number;
  error: string;
}

interface ReviewsSchema {
  id: string;
  rubric_id: string;
  paper_id: string;
  reviewer_name: string | null;
  reviewer_email: string | null;
  completed: boolean;
  due_date: Date | null;
  total_score: string | null;
  status: string | null;
  created_at: Date;
}

interface RubricAnswersSchema {
  rubric_question_section: string;
  rubric_question_index: string;
  score: string | null;
  reasoning: string | null;
}

export async function getReview(
  args: GetReviewArgs,
): Promise<GetReviewResult | GetReviewError> {
  try {
    const reviewResult = await query<ReviewsSchema>(
      `SELECT 
         reviews.id, 
         reviews.rubric_id, 
         reviews.paper_id, 
         reviews.reviewer_name, 
         reviews.reviewer_email, 
         reviews.completed, 
         reviews.due_date, 
         reviews.total_score, 
         reviews.created_at
       FROM reviews
       JOIN papers ON reviews.paper_id = papers.id
       JOIN issues ON papers.issue_id = issues.id
       JOIN journals ON issues.journal_id = journals.id
       WHERE journals.owner_id = $1
         AND reviews.id = $2::uuid`,
      [args.userID, args.reviewID],
    );

    // Return error if the review does not exist, or if the review is not completed
    if (reviewResult.rowCount === 0) {
      return {
        statusCode: 404,
        error: `Review not found: ${args.reviewID}`,
      };
    } else if (!reviewResult.rows[0].completed) {
      return {
        statusCode: 400,
        error: "Review is not complete",
      };
    }

    // Select all linked answers
    const answersResult = await query<RubricAnswersSchema>(
      `SELECT
         rubric_question_section,
         rubric_question_index,
         score,
         reasoning
       FROM rubric_answers
       WHERE review_id = $1::uuid
       ORDER BY rubric_question_section ASC, rubric_question_index ASC`,
      [args.reviewID],
    );

    const reviewRow = reviewResult.rows[0];
    return {
      statusCode: 200,
      reviewID: reviewRow.id,
      rubricID: reviewRow.rubric_id,
      paperID: reviewRow.paper_id,
      deadline: reviewRow.due_date,
      createdAt: reviewRow.created_at,
      answers: answersResult.rows.map((ans) => ({
        questionSection: Number(ans.rubric_question_section),
        questionIndex: Number(ans.rubric_question_index),
        score: ans.score !== null ? Number(ans.score) : null,
        reasoning: ans.reasoning,
      })),
      totalScore:
        reviewRow.total_score !== null ? Number(reviewRow.total_score) : null,
      reviewerName: reviewRow.reviewer_name,
      reviewerEmail: reviewRow.reviewer_email,
    };
  } catch (err) {
    console.error("getReview failed", err);
    return {
      statusCode: 500,
      error: "Failed to get review",
    };
  }
}
