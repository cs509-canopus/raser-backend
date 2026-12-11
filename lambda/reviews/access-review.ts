import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import {
  GenerateReviewStringArgs,
  generateReviewString,
} from "./shared/generate-review-string";
import { parseScoreExplanations } from "./shared/parse-score-explanations";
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
  paperTitle: string;
  rubric: {
    questions: {
      section: number;
      index: number;
      question: string | null;
      scoreExplanations: string[];
    }[];
    title: string;
  };
  answers: {
    questionSection: number;
    questionIndex: number;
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
  rubric_title: string;
  paper_title: string;
}

interface RubricQuestionSchema {
  section: number;
  index: number;
  question: string | null;
  score_explanations: string | null;
}

interface ReviewAnswerSchema {
  rubric_question_section: number;
  rubric_question_index: number;
  score: string | null;
  reasoning: string | null;
}

interface GenerateReviewSchema {
  paperTitle: string;
  reviewerName?: string;
  rubricTitle: string;
  highQualityThreshold: number;
  lowQualityThreshold: number;
}

interface GenerateReviewAnswersResult {
  rubricSection: number;
  rubricQuestion: string | null;
  score: string | null;
  reasoning: string | null;
}

type Section = {
  title: string;
  questions: {
    question: string;
    givenScore: number;
    explanations: string;
  }[];
};

/** Titles of the 5 rubric sections, in order (section 1 is index 0) */
export const sectionTitles = [
  "Introduction",
  "Materials & Sourcing",
  "Methodology & Reproducibility",
  "Replication, Risk of Bias & Statistics",
  "Reporting & Transparency",
];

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
        rubrics.title AS rubric_title,
        papers.title AS paper_title
      FROM reviews
      JOIN rubrics ON reviews.rubric_id = rubrics.id
      JOIN papers ON reviews.paper_id = papers.id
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
      // get review string args - this part doesnt include sections
      const generatedReviewStringArgs = await query<GenerateReviewSchema>(
        `SELECT
            papers.title                 AS "paperTitle",
            reviews.reviewer_name        AS "reviewerName",
            rubrics.title                AS "rubricTitle",
            rubrics.high_score_threshold AS "highQualityThreshold",
            rubrics.low_score_threshold  AS "lowQualityThreshold"
        FROM reviews
        JOIN papers ON reviews.paper_id = papers.id
        JOIN rubrics ON reviews.rubric_id = rubrics.id
        WHERE reviews.id = $1::uuid`,
        [reviewRow.id],
      );
      // get every question in the rubric along with this review's answer to it
      const questionsArgs = await query<GenerateReviewAnswersResult>(
        `SELECT
            rq.section     AS "rubricSection",
            rq.question    AS "rubricQuestion",
            ra.score       AS "score",
            ra.reasoning   AS "reasoning"
         FROM rubric_questions rq
         LEFT JOIN rubric_answers ra
           ON ra.rubric_question_rubric_id = rq.rubric_id
          AND ra.rubric_question_section   = rq.section
          AND ra.rubric_question_index     = rq.index
          AND ra.review_id = $2::uuid
         WHERE rq.rubric_id = $1::uuid
         ORDER BY rq.section ASC, rq.index ASC`,
        [reviewRow.rubric_id, reviewRow.id],
      );

      const sections: Section[] = sectionTitles.map((title) => ({
        title,
        questions: [],
      }));
      for (const row of questionsArgs.rows) {
        const section = sections[Number(row.rubricSection) - 1];
        if (!section) {
          throw new Error(
            `Rubric ${reviewRow.rubric_id} has unexpected section ${row.rubricSection}`,
          );
        }
        section.questions.push({
          question: row.rubricQuestion ?? "",
          givenScore: Number(row.score ?? 0),
          explanations: row.reasoning ?? "",
        });
      }

      const generatedReviewString = generatedReviewStringArgs.rows[0];
      const generatedStringArgs: GenerateReviewStringArgs = {
        paperName: generatedReviewString.paperTitle,
        reviewerName: generatedReviewString.reviewerName,
        rubricTitle: generatedReviewString.rubricTitle,
        highQualityThreshold: generatedReviewString.highQualityThreshold,
        lowQualityThreshold: generatedReviewString.lowQualityThreshold,
        sections: sections,
      };

      const reviewString = generateReviewString(generatedStringArgs);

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

    // get every question in the rubric
    const questionsResults = await query<RubricQuestionSchema>(
      `SELECT
        section,
        index,
        question,
        score_explanations
       FROM rubric_questions
       WHERE rubric_id = $1::uuid
       ORDER BY section ASC, index ASC`,
      [reviewRow.rubric_id],
    );

    // get answers saved so far, keyed to their question
    const answersResults = await query<ReviewAnswerSchema>(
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

    return {
      statusCode: 200,
      reviewID: reviewRow.id,
      rubricID: reviewRow.rubric_id,
      paperID: reviewRow.paper_id,
      pin: reviewRow.pin,
      completed: reviewRow.completed,
      paperTitle: reviewRow.paper_title,
      rubric: {
        title: reviewRow.rubric_title,
        questions: questionsResults.rows.map((row) => ({
          section: row.section,
          index: row.index,
          question: row.question,
          scoreExplanations: parseScoreExplanations(row.score_explanations),
        })),
      },
      answers: answersResults.rows.map((ans) => ({
        questionSection: ans.rubric_question_section,
        questionIndex: ans.rubric_question_index,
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
