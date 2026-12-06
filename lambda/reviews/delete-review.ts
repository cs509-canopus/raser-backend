import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { withTransaction } from "../db";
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

  // Get ID of logged-in user
  const userID = getUserID(event);
  if (!userID) {
    return buildResponse(401, { error: "Unauthorized" });
  }

  const result = await deleteReview({
    userID,
    reviewID: validatedPath.reviewID,
  });

  // Build response object
  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export interface DeleteReviewArgs {
  userID: string;
  reviewID: string;
}

export interface DeleteReviewResult {
  statusCode: number;
  reviewID: string;
}

export interface DeleteReviewError {
  statusCode: number;
  error: string;
}

interface ReviewStartedSchema {
  id: string;
  started: boolean;
}

/**
 * Deletes a review that has not been started, unassigning its reviewer, along with any
 * answers linked to it. 
 * @prop userID - ID of the logged-in user, who must own the journal the review's paper is in
 * @prop reviewID - ID of the review to delete
 * @returns deleted review ID, or error if deletion fails
 */
export async function deleteReview(
  args: DeleteReviewArgs,
): Promise<DeleteReviewResult | DeleteReviewError> {
  try {
    return await withTransaction(async (client) => {
      // Find the review under a journal owned by this user, and lock it so no answers can
      // be added before it is deleted
      const reviewResult = await client.query<ReviewStartedSchema>(
        `SELECT
           reviews.id,
           (reviews.completed OR EXISTS (
             SELECT 1 FROM rubric_answers
             WHERE rubric_answers.review_id = reviews.id
               AND (rubric_answers.score IS NOT NULL
                    OR rubric_answers.reasoning IS NOT NULL)
           )) AS started
         FROM reviews
         JOIN papers ON reviews.paper_id = papers.id
         JOIN issues ON papers.issue_id = issues.id
         JOIN journals ON issues.journal_id = journals.id
         WHERE journals.owner_id = $1
           AND reviews.id = $2::uuid
         FOR UPDATE OF reviews`,
        [args.userID, args.reviewID],
      );

      // Return error if the review does not exist, or if the review has been started
      if (reviewResult.rowCount === 0) {
        return {
          statusCode: 404,
          error: `Review not found: ${args.reviewID}`,
        };
      } else if (reviewResult.rows[0].started) {
        return {
          statusCode: 400,
          error: "Review already started",
        };
      }

      // Delete all linked answers (there should be none, but just to be safe)
      await client.query(
        `DELETE FROM rubric_answers
         WHERE review_id = $1::uuid`,
        [args.reviewID],
      );

      // Delete the review
      await client.query(
        `DELETE FROM reviews
         WHERE id = $1::uuid`,
        [args.reviewID],
      );

      return {
        statusCode: 200,
        reviewID: args.reviewID,
      };
    });
  } catch (err) {
    console.error("deleteReview failed", err);
    return {
      statusCode: 500,
      error: "Failed to delete review",
    };
  }
}
