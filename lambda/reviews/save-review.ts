import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";

import { query, withTransaction } from "../db";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  reviewID: z.uuid(),
});

const bodySchema = z.object({
  pin: z.string().trim().nonempty(),
  answers: z.array(
    z.object({
      questionSection: z.number().int().positive(),
      questionIndex: z.number().int().nonnegative(),
      score: z.number().int().min(1).max(5).nullable(),
      reasoning: z.string().nullable(),
    }),
  ),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const { result: path, errors: pathErrors } = validate(
    pathSchema,
    event.pathParameters ?? {},
  );

  let bodyArgs;

  try {
    bodyArgs = JSON.parse(event.body ?? "{}");
  } catch {
    return buildResponse(400, {
      error: "Invalid JSON body",
    });
  }

  const { result: body, errors: bodyErrors } = validate(bodySchema, bodyArgs);

  if (pathErrors || bodyErrors) {
    return buildResponse(400, {
      error: "Input error",
      pathErrors,
      bodyErrors,
    });
  }

  const result = await saveReviewAnswers({
    reviewID: path.reviewID,
    pin: body.pin,
    answers: body.answers,
  });

  const { statusCode, ...responseBody } = result;

  return buildResponse(statusCode, responseBody);
};

interface SaveReviewAnswersArgs {
  reviewID: string;
  pin: string;
  answers: {
    questionSection: number;
    questionIndex: number;
    score: number | null;
    reasoning: string | null;
  }[];
}

export async function saveReviewAnswers(args: SaveReviewAnswersArgs) {
  // Check for repeated answers
  const seen = new Set<string>();
  const hasRepeats = args.answers.some((answer) => {
    const key = `${answer.questionSection}|${answer.questionIndex}`;
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
    return false;
  });

  if (hasRepeats) {
    return {
      statusCode: 400,
      error: "Cannot pass same question more than once",
    };
  }

  try {
    return await withTransaction(async (client) => {
      const reviewResult = await client.query<{
        id: string;
        rubric_id: string;
        completed: boolean;
      }>(
        `SELECT id, rubric_id, completed
         FROM reviews
         WHERE id = $1::uuid
           AND pin = $2`,
        [args.reviewID, args.pin],
      );

      if (reviewResult.rowCount === 0) {
        return {
          statusCode: 403,
          error: "Incorrect PIN or invalid review.",
        };
      }

      const review = reviewResult.rows[0];

      if (review.completed) {
        return {
          statusCode: 400,
          error: "This review has already been completed.",
        };
      }

      for (const answer of args.answers) {
        const result = await client.query(
          `INSERT INTO rubric_answers (
             rubric_question_rubric_id,
             rubric_question_section,
             rubric_question_index,
             review_id,
             score,
             reasoning
           )
           SELECT
             $1::uuid,
             $2,
             $3,
             $4::uuid,
             $5,
             $6
           WHERE EXISTS (
             SELECT 1
             FROM rubric_questions
             WHERE rubric_id = $1::uuid
               AND section = $2
               AND index = $3
           )
           ON CONFLICT (
             rubric_question_rubric_id,
             rubric_question_section,
             rubric_question_index,
             review_id
           )
           DO UPDATE SET
             score = EXCLUDED.score,
             reasoning = EXCLUDED.reasoning`,
          [
            review.rubric_id,
            answer.questionSection,
            answer.questionIndex,
            args.reviewID,
            answer.score,
            answer.reasoning,
          ],
        );

        if (result.rowCount === 0) {
          await client.query("ROLLBACK");
          return {
            statusCode: 400,
            error: "Invalid rubric question.",
          };
        }
      }

      return {
        statusCode: 200,
        message: "Review answers saved successfully.",
      };
    });
  } catch (err) {
    console.error("saveReviewAnswers failed:", err);

    return {
      statusCode: 500,
      error: "Failed to save review answers.",
    };
  }
}
