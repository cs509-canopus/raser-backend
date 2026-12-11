import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  reviewID: z.uuid(),
});

const bodySchema = z.object({
  pin: z.string().trim().nonempty(),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  // extract and validate path params
  const pathParams = event.pathParameters ?? {};
  const { result: validatedPath, errors: pathErrors } = validate(
    pathSchema,
    pathParams,
  );

  // extract and validate body
  let bodyArgs;
  try {
    bodyArgs = JSON.parse(event.body ?? "{}");
  } catch {
    return buildResponse(400, {
      error: "Invalid JSON Body",
    });
  }

  const { result: validateBody, errors: bodyErrors } = validate(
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

  const reviewID = validatedPath.reviewID;
  const pin = validateBody.pin;

  // access the rubric for the current review
  const result = await accessReview({
    reviewID,
    pin,
  });

  // construct response object
  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export interface AccessReviewArgs {
  reviewID: string;
  pin: string | undefined;
}

export interface AccessReviewResult {
  statusCode: number;
  reviewID: string;
  rubricID: string;
  paperID: string;
  pin: string;
  completed: false;
  answers: {
    score: number | null;
    reasoning: string | null;
  }[];
}

export interface AccessReviewResultCompleted {
  statusCode: number;
  reviewID: string;
  rubricID: string;
  paperID: string;
  pin: string;
  completed: true;
  reviewString: string;
}

export interface AccessReviewError {
  statusCode: number;
  error: string;
}

interface ReviewSchema {
  id: string;
  rubric_id: string;
  paper_id: string;
  pin: string;
  completed: boolean;
}

interface ReviewAnswerSchema {
  score: string | null;
  reasoning: string | null;
}

export async function accessReview(
  args: AccessReviewArgs,
): Promise<
  AccessReviewResult | AccessReviewResultCompleted | AccessReviewError
> {
  try {
    // check if review exists
    const reviewResult = await query<ReviewSchema>(
      `SELECT 
        reviews.id,
        reviews.rubric_id,
        reviews.paper_id,
        reviews.pin,
        reviews.completed,
      FROM reviews
      WHERE reviews.id = $1`,
      [args.reviewID],
    );

    // return error if the review doesn't exist
    if (reviewResult.rowCount == 0) {
      return {
        statusCode: 404,
        error: `Review not found: ${args.reviewID}`,
      };
    }

    // check if pins match
    const reviewerPin = args.pin; // pin collected from reviewer
    const reviewPin = reviewResult.rows[0].pin; // actual review pin
    // pins do not match
    if (reviewerPin != reviewPin) {
      return {
        statusCode: 403,
        error: "Incorrect pin",
      };
    }
    // pins match -> create response
    const reviewRow = reviewResult.rows[0];

    // check if completed  = true -> return string of rubric instead of answers[]
    if (reviewRow.completed == true) {
      // TODO: call function to turn rubric into a string
      const reviewString = "";
      return {
        statusCode: 200,
        reviewID: reviewRow.id,
        rubricID: reviewRow.rubric_id,
        paperID: reviewRow.paper_id,
        pin: reviewRow.pin,
        completed: reviewRow.completed,
        reviewString: reviewString,
      };
    }

    // get answers' scores and reasoning
    const answersResults = await query<ReviewAnswerSchema>(
      `SELECT
        score,
        reasoning
       FROM rubric_answers
       WHERE review_id = $1::uuid`,
      [args.reviewID],
    );

    return {
      statusCode: 200,
      reviewID: reviewRow.id,
      rubricID: reviewRow.rubric_id,
      paperID: reviewRow.paper_id,
      pin: reviewRow.pin,
      completed: reviewRow.completed,
      answers: answersResults.rows.map((ans) => ({
        score: ans.score !== null ? Number(ans.score) : null,
        reasoning: ans.reasoning,
      })),
    };
  } catch (e) {
    console.error("accessReview failed", e);
    return {
      statusCode: 500,
      error: "Failed to access review",
    };
  }
}
