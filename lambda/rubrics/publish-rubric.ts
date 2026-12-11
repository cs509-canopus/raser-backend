import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
} from "aws-lambda";
import { withTransaction } from "../db";
import { getUserID } from "../auth";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const pathSchema = z.object({
  rubricID: z.uuid(),
});

// Sections currently supported by the rubric editor
const REQUIRED_SECTIONS = [1, 2, 3, 4, 5];

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  // Extract and validate path params
  const pathParams = event.pathParameters || {};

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
    return buildResponse(401, {
      error: "Unauthorized",
    });
  }

  // Publish the selected rubric
  const result = await publishRubric({
    userID,
    rubricID: validatedPath.rubricID,
  });

  // Construct response object
  if ("error" in result) {
    let status = 400;

    if (result.error.includes("not found")) {
      status = 404;
    } else if (result.error.startsWith("Failed")) {
      status = 500;
    }

    return buildResponse(status, {
      error: result.error,
    });
  }

  return buildResponse(200, result);
};

// Types

export interface PublishRubricArgs {
  userID: string;
  rubricID: string;
}

export interface PublishRubricResult {
  rubricID: string;
  publicationDate: Date;
}

export interface PublishRubricError {
  error: string;
}

// Publish rubric

export async function publishRubric(
  args: PublishRubricArgs,
): Promise<PublishRubricResult | PublishRubricError> {
  try {
    return await withTransaction(async (client) => {
      // Check whether the rubric exists under this user
      const rubricResult = await client.query<{
        id: string;
        publication_date: Date | null;
        status: string;
      }>(
        `SELECT
           id,
           publication_date,
           status
         FROM rubrics
         WHERE id = $1::uuid
         AND designer_id = $2
         FOR UPDATE`,
        [args.rubricID, args.userID],
      );

      // Return error if the chosen rubric does not exist
      if (rubricResult.rowCount === 0) {
        return {
          error: `Rubric not found: ${args.rubricID}`,
        };
      }

      const rubric = rubricResult.rows[0];

      // Return error if the rubric is deprecated
      if (rubric.status === "deprecated") {
        return {
          error: "Cannot publish a deprecated rubric",
        };
      }

      // Return error if the rubric is already published
      if (rubric.publication_date !== null) {
        return {
          error: "Cannot publish an already published rubric",
        };
      }

      // Check that every required section contains at least one question
      const missingSectionsResult = await client.query<{
        section: number;
      }>(
        `SELECT required.section
         FROM unnest($2::integer[]) AS required(section)
         WHERE NOT EXISTS (
           SELECT 1
           FROM rubric_questions q
           WHERE q.rubric_id = $1::uuid
           AND q.section = required.section
         )
         ORDER BY required.section`,
        [args.rubricID, REQUIRED_SECTIONS],
      );

      // Return error if any required section is empty
      if (missingSectionsResult.rowCount !== 0) {
        const missingSections = missingSectionsResult.rows
          .map((row) => row.section)
          .join(", ");

        return {
          error: `Cannot publish rubric. The following sections must contain at least one question: ${missingSections}`,
        };
      }

      // Publish rubric by setting the publication date
      const publishResult = await client.query<{
        publication_date: Date;
      }>(
        `UPDATE rubrics
         SET publication_date = now()
         WHERE id = $1::uuid
         RETURNING publication_date`,
        [args.rubricID],
      );

      return {
        rubricID: args.rubricID,
        publicationDate: publishResult.rows[0].publication_date,
      };
    });
  } catch (err) {
    console.error("publishRubric failed", err);

    return {
      error: "Failed to publish rubric",
    };
  }
}
