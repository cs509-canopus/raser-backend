import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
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
  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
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
  paperID: string;
  rubricID: string;
  rubricTitle: string;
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
  id: string;
  rubric_id: string;
  paper_id: string;
  reviewer_name: string | null;
  reviewer_email: string | null;
  pin: string;
  completed: boolean;
  due_date: Date | null;
  total_score: number | null;
  status: string | null;
  created_at: string;
}

export async function createReview(
  args: CreateReviewArgs,
): Promise<CreateReviewResult | CreateReviewError> {
  try {
    const paperByUserResult = await query(
      `SELECT is_closed FROM papers 
       JOIN issues ON papers.issue_id = issues.id
       JOIN journals ON issues.journal_id = journals.id
       WHERE journals.owner_id = $1 AND papers.id = $2::uuid`,
      [args.userID, args.paperID],
    );

    // Return error if the paper does not exist under a journal owned by this user
    if (paperByUserResult.rowCount === 0) {
      return {
        statusCode: 404,
        error: `Paper not found: ${args.paperID}`,
      };
    }

    // Return error if the paper is closed
    if (paperByUserResult.rows[0].is_closed) {
      return {
        statusCode: 400,
        error: "Paper is closed",
      };
    }

    const rubricResult = await query(
      `SELECT title, publication_date, replaced_by_id FROM rubrics
       WHERE (id = $1::uuid AND publication_date IS NOT NULL)
       OR (id = $1::uuid AND designer_id = $2)`,
      [args.rubricID, args.userID],
    );

    // Return error if the rubric is not published or deprecated (error message
    // is different if the user owns the rubric)
    if (rubricResult.rowCount === 0) {
      return {
        statusCode: 404,
        error: `Rubric not found: ${args.rubricID}`,
      };
    } else if (rubricResult.rows[0].publication_date === null) {
      return {
        statusCode: 400,
        error: "Rubric must be published",
      };
    } else if (rubricResult.rows[0].replaced_by_id !== null) {
      return {
        statusCode: 400,
        error: "Rubric is deprecated",
      };
    }

    // Random 6-digit pin
    const pin = String(Math.floor(100000 + Math.random() * 900000));

    const insertReviewResult = await query<ReviewsSchema>(
      `INSERT INTO reviews (rubric_id, paper_id, due_date, pin, reviewer_name, reviewer_email)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6) 
       RETURNING *`,
      [
        args.rubricID,
        args.paperID,
        args.deadline,
        pin,
        args.reviewerName ?? null,
        args.reviewerEmail ?? null,
      ],
    );

    if (insertReviewResult.rowCount === 0) {
      return {
        statusCode: 500,
        error: "Failed to create review",
      };
    }

    // Return created entry
    const reviewRow = insertReviewResult.rows[0];
    return {
      statusCode: 201,
      reviewID: reviewRow.id,
      paperID: reviewRow.paper_id,
      rubricID: reviewRow.rubric_id,
      rubricTitle: rubricResult.rows[0].title,
      deadline: reviewRow.due_date || args.deadline,
      pin: reviewRow.pin,
      reviewerName: reviewRow.reviewer_name,
      reviewerEmail: reviewRow.reviewer_email,
    };
  } catch (err) {
    console.error("createReview failed", err);
    return {
      statusCode: 500,
      error: "Failed to create review",
    };
  }
}
