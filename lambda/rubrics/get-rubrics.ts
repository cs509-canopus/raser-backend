import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
import { getUserID } from "../auth";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";
import type { RubricStatus } from "./shared/types";

const pathSchema = z.object({
  rubricID: z.uuid(),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  // Extract path params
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
    return buildResponse(401, { error: "Unauthorized" });
  }

  // Get the selected rubric
  const result = await getRubric({ rubricID: validatedPath.rubricID, userID });

  if ("error" in result) {
    const status = result.error.startsWith("Failed") ? 500 : 404;
    return buildResponse(status, { error: result.error });
  }
  return buildResponse(200, result);
};

export interface GetRubricArgs {
  rubricID: string;
  userID: string;
}

export interface RubricQuestion {
  section: number;
  index: number;
  question: string | null;
  scoreExplanations: string | null;
}

export interface GetRubricResult {
  rubricID: string;
  designerID: string;
  title: string;
  questions: RubricQuestion[];
  highQualityThreshold: number;
  lowQualityThreshold: number;
  publicationDate: Date | null;
  deprecationDate: Date | null;
  status: RubricStatus;
  isFavorite: boolean;
  replacedByID: string | null;
  createdAt: Date;
}

export interface GetRubricError {
  error: string;
}

interface RubricsSchema {
  id: string;
  designer_id: string;
  title: string;
  high_score_threshold: number;
  low_score_threshold: number;
  publication_date: Date | null;
  deprecation_date: Date | null;
  status: RubricStatus;
  is_favorite: boolean;
  replaced_by_id: string | null;
  created_at: Date;
}

interface RubricQuestionsSchema {
  section: number;
  index: number;
  question: string | null;
  score_explanations: string | null;
}

export async function getRubric(
  args: GetRubricArgs,
): Promise<GetRubricResult | GetRubricError> {
  try {
    // Select rubric only if it is published or belongs to the authenticated user
    const rubricResult = await query<RubricsSchema>(
      `SELECT
         id,
         designer_id,
         title,
         high_score_threshold,
         low_score_threshold,
         publication_date,
         deprecation_date,
         status,
         is_favorite,
         replaced_by_id,
         created_at
       FROM rubrics
       WHERE id = $1::uuid
         AND (publication_date IS NOT NULL OR designer_id = $2)`,
      [args.rubricID, args.userID],
    );

    // Return error if rubric does not exist or is unpublished and does not belong to user
    if (rubricResult.rowCount === 0) {
      return {
        error: `Could not get rubric with ID ${args.rubricID}`,
      };
    }

    // Select all linked questions
    const questionsResult = await query<RubricQuestionsSchema>(
      `SELECT
         section,
         index,
         question,
         score_explanations
       FROM rubric_questions
       WHERE rubric_id = $1::uuid
       ORDER BY section ASC, index ASC`,
      [args.rubricID],
    );

    // Construct response object
    const rubricRow = rubricResult.rows[0];

    return {
      rubricID: rubricRow.id,
      designerID: rubricRow.designer_id,
      title: rubricRow.title,
      questions: questionsResult.rows.map((row) => ({
        section: row.section,
        index: row.index,
        question: row.question,
        scoreExplanations: row.score_explanations,
      })),
      highQualityThreshold: rubricRow.high_score_threshold,
      lowQualityThreshold: rubricRow.low_score_threshold,
      publicationDate: rubricRow.publication_date,
      deprecationDate: rubricRow.deprecation_date,
      status: rubricRow.status,
      isFavorite: rubricRow.is_favorite,
      replacedByID: rubricRow.replaced_by_id,
      createdAt: rubricRow.created_at,
    };
  } catch (err) {
    console.error("getRubric failed", err);
    return { error: "Failed to get rubric" };
  }
}
