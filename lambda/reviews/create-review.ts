import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
import { DatabaseError } from "pg";
import { getUserID } from "../auth";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  paperID: z.uuid(),
});

const bodySchema = z.object({
  rubricID: z.uuid(),
  deadline: z.iso.date(),
  reviewerName: z.string().optional(),
  reviewerEmail: z.email().optional(),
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

  // Extract and validate body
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

  // Return 400 early on input error
  if (pathErrors || bodyErrors) {
    return buildResponse(400, {
      error: "Input error",
      pathErrors,
      bodyErrors,
    });
  }

  // Get ID of logged-in user
  const userID = getUserID(event);
  if (!userID) {
    return buildResponse(401, { error: "Unauthorized" });
  }

  const result = await createReview({
    userID,
    paperID: validatedPath.paperID,
    rubricID: validatedBody.rubricID,
    deadline: new Date(validatedBody.deadline),
    reviewerName: validatedBody.reviewerName,
    reviewerEmail: validatedBody.reviewerEmail,
  });

  // Return response object
  return buildResponse(result.statusCode, {})
};

export interface CreateReviewArgs {
  userID: string;
  paperID: string;
  rubricID: string;
  deadline: Date;
  reviewerName?: string;
  reviewerEmail?: string;
}

export interface CreateReviewResult {
  statusCode: number;
  reviewID: string;
  rubricID: string;
  deadline: Date;
  pin: string;
  reviewerName: string | null;
  reviewerEmail: string | null;
}

export interface CreateReviewError {
  statusCode: number;
  error: string;
}

interface ReviewsSchema {

}

export async function createReview(args: CreateReviewArgs): Promise<CreateReviewResult | CreateReviewError> {
  try {
    const createReviewResult = await query(`INSERT INTO`);
  } catch (err) {

  }
}

