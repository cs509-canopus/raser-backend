import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
} from "aws-lambda";
import { pool } from "../db";

const resultParams: Partial<APIGatewayProxyResult> = {
  isBase64Encoded: false,
  headers: {
    "Access-Control-Allow-Origin": "*",
  },
  multiValueHeaders: {},
};

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const pathParams = event.pathParameters || {};

  let error = "";

  if (!pathParams.rubricID) {
    error = "Missing path parameter: rubricID";
  }

  let bodyArgs: any;

  try {
    bodyArgs = JSON.parse(event.body ?? "{}");
  } catch {
    error = "Invalid JSON body";
  }

  if (error === "" && (
    !bodyArgs ||
    typeof bodyArgs !== "object" ||
    Array.isArray(bodyArgs)
  )) {
    error = "Invalid request body";
  }

  if (error === "") {
    if (!Object.hasOwn(bodyArgs, "section")) {
      error = "Missing body parameter: section";
    } else if (!Object.hasOwn(bodyArgs, "question")) {
      error = "Missing body parameter: question";
    } else if (!Object.hasOwn(bodyArgs, "scoreExplanations")) {
      error = "Missing body parameter: scoreExplanations";
    }
  }

  if (
    error === "" &&
    (!Number.isInteger(bodyArgs.section) ||
      bodyArgs.section < 0)
  ) {
    error = "section must be a non-negative integer";
  }

  if (
    error === "" &&
    (typeof bodyArgs.question !== "string" ||
      bodyArgs.question.trim() === "")
  ) {
    error = "question must be a non-empty string";
  }

  if (
    error === "" &&
    (!Array.isArray(bodyArgs.scoreExplanations) ||
      !bodyArgs.scoreExplanations.every(
        (item: unknown) => typeof item === "string"
      ))
  ) {
    error = "scoreExplanations must be an array of strings";
  }

  if (error !== "") {
    return {
      statusCode: 400,
      body: JSON.stringify({ error }),
      ...resultParams,
    };
  }

  const result = await createRubricQuestion({
    rubricID: pathParams.rubricID!,
    section: bodyArgs.section,
    question: bodyArgs.question.trim(),
    scoreExplanations: bodyArgs.scoreExplanations,
  });

  return {
    statusCode: "error" in result ? 400 : 201,
    body: JSON.stringify(result),
    ...resultParams,
  };
};

// Types

export interface CreateQuestionArgs {
  rubricID: string;
  section: number;
  question: string;
  scoreExplanations: string[];
}

export interface CreateQuestionResult {
  rubricID: string;
  section: number;
  index: number;
  question: string;
  scoreExplanations: string[];
}

export interface CreateQuestionError {
  error: string;
}

interface RubricQuestionsSchema {
  rubric_id: string;
  section: number;
  index: number;
  question: string;
  score_explanations: string | null;
}

// Create question

export async function createRubricQuestion(
  args: CreateQuestionArgs,
): Promise<CreateQuestionResult | CreateQuestionError> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Verify rubric exists and lock its row.
    // Requests creating questions in the same rubric
    // must wait for one another.
    const rubricResult = await client.query(
      `SELECT id
       FROM rubrics
       WHERE id = $1::uuid
       FOR UPDATE`,
      [args.rubricID],
    );

    if (rubricResult.rowCount === 0) {
      await client.query("ROLLBACK");

      return {
        error: `Could not find rubric with ID ${args.rubricID}`,
      };
    }

    // Calculate the next index for this section only.
    const indexResult = await client.query<{ next_index: number }>(
      `SELECT COALESCE(MAX(index), 0) + 1 AS next_index
       FROM rubric_questions
       WHERE rubric_id = $1::uuid
       AND section = $2`,
      [args.rubricID, args.section],
    );

    const nextIndex = indexResult.rows[0].next_index;

    // Insert question using backend-assigned index.
    const createQuestionResult =
      await client.query<RubricQuestionsSchema>(
        `INSERT INTO rubric_questions (
           rubric_id,
           section,
           index,
           question,
           score_explanations
         )
         VALUES ($1::uuid, $2, $3, $4, $5)
         RETURNING *`,
        [
          args.rubricID,
          args.section,
          nextIndex,
          args.question,
          JSON.stringify(args.scoreExplanations),
        ],
      );

    if (createQuestionResult.rowCount === 0) {
      throw new Error("Could not create rubric question");
    }

    await client.query("COMMIT");

    const questionRow = createQuestionResult.rows[0];

    return {
      rubricID: questionRow.rubric_id,
      section: questionRow.section,
      index: questionRow.index,
      question: questionRow.question ?? "",
      scoreExplanations: JSON.parse(
        questionRow.score_explanations ?? "[]"
      ),
    };

  } catch (err) {
    await client.query("ROLLBACK");

    const dbError = err as { code?: string };

    if (dbError.code === "23505") {
      console.error("Duplicate key error", err);

      return {
        error: "Rubric question already exists",
      };
    }

    console.error("createRubricQuestion failed", err);

    return {
      error: `Failed to create rubric question: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };

  } finally {
    client.release();
  }
}

