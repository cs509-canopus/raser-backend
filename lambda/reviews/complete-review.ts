import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { withTransaction } from "../db";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  reviewID: z.uuid(),
});

const bodySchema = z.object({
  pin: z.string(),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const pathParams = event.pathParameters ?? {};
  const { result: validatedPath, errors: pathErrors } = validate(
    pathSchema,
    pathParams,
  );

  let bodyArgs;
  try {
    bodyArgs = JSON.parse(event.body ?? "{}");
  } catch {
    return buildResponse(400, {
      error: "Invalid JSON body",
    });
  }
  const { result: validatedBody, errors: bodyErrors } = validate(
    bodySchema,
    bodyArgs,
  );

  if (pathErrors || bodyErrors) {
    return buildResponse(400, {
      error: "Input error",
      pathErrors,
      bodyErrors,
    });
  }

  const result = await completeReview({
    reviewID: validatedPath.reviewID,
    pin: validatedBody.pin,
  });

  // Build response object
  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export interface CompleteReviewArgs {
  reviewID: string;
  pin: string;
}

export interface CompleteReviewResult {
  statusCode: number;
  reviewID: string;
  totalScore: number;
}

export interface CompleteReviewError {
  statusCode: number;
  error: string;
}

interface ReviewRow {
  id: string;
  rubric_id: string;
  completed: boolean;
  pin: string;
}

interface QuestionCountRow {
  question_count: string;
}

interface AnswerAggRow {
  answer_count: string;
  unanswered_count: string;
  total_score: string | null;
}

export async function completeReview(
  args: CompleteReviewArgs,
): Promise<CompleteReviewResult | CompleteReviewError> {
  try {
    return await withTransaction(async (client) => {
      const reviewResult = await client.query<ReviewRow>(
        `SELECT id, rubric_id, completed, pin FROM reviews
         WHERE id = $1::uuid
         FOR UPDATE`,
        [args.reviewID],
      );

      if (reviewResult.rowCount === 0) {
        return {
          statusCode: 404,
          error: `Review not found: ${args.reviewID}`,
        };
      }

      const review = reviewResult.rows[0];
      if (review.pin !== args.pin) {
        return {
          statusCode: 403,
          error: "Invalid pin",
        };
      }

      if (review.completed) {
        return {
          statusCode: 400,
          error: "Review is already complete",
        };
      }

      const questionCountResult = await client.query<QuestionCountRow>(
        `SELECT COUNT(*) AS question_count FROM rubric_questions
         WHERE rubric_id = $1::uuid`,
        [review.rubric_id],
      );
      const questionCount = Number(questionCountResult.rows[0].question_count);

      const answerAggResult = await client.query<AnswerAggRow>(
        `SELECT
           COUNT(*) AS answer_count,
           COUNT(*) FILTER (WHERE score IS NULL) AS unanswered_count,
           SUM(score) AS total_score
         FROM rubric_answers
         WHERE review_id = $1::uuid`,
        [args.reviewID],
      );
      const answerAgg = answerAggResult.rows[0];
      const answerCount = Number(answerAgg.answer_count);
      const unansweredCount = Number(answerAgg.unanswered_count);

      // Every question needs an answered (scored) entry before a review can complete
      if (answerCount < questionCount || unansweredCount > 0) {
        return {
          statusCode: 400,
          error: "Every question must be scored before completing the review",
        };
      }

      const totalScore = answerAgg.total_score
        ? Number(answerAgg.total_score)
        : 0;

      const updateResult = await client.query<{ id: string }>(
        `UPDATE reviews SET completed = true, total_score = $2
         WHERE id = $1::uuid
         RETURNING id`,
        [args.reviewID, totalScore],
      );

      if (updateResult.rowCount === 0) {
        return {
          statusCode: 500,
          error: "Failed to complete review",
        };
      }

      return {
        statusCode: 200,
        reviewID: updateResult.rows[0].id,
        totalScore,
      };
    });
  } catch (err) {
    console.error("completeReview failed", err);
    return {
      statusCode: 500,
      error: "Failed to complete review",
    };
  }
}
