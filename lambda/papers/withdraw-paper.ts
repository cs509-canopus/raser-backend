// POST /papers/{paperID}/withdraw
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query as realQuery } from "../db";
import { getUserID } from "../auth";
import {
  withdrawPaper,
  getPaperById,
  hasAnyReview,
} from "./shared/papers-repo";
import { errorResult, type CoreResult, type QueryFn } from "./shared/types";
import { buildResponse } from "../response-builder";

export async function withdrawPaperCore(
  paperId: string | undefined,
  userId: string | undefined,
  query: QueryFn,
): Promise<CoreResult> {
  if (!userId) {
    return errorResult(401, "Unauthorized");
  }

  if (!paperId) {
    return errorResult(400, "Invalid paperID");
  }

  try {
    // only the owner of the paper's journal can withdraw it
    const existing = await getPaperById(query, paperId, userId);
    if (!existing) {
      return errorResult(400, "Invalid paperID");
    }

    // papers with reviewers get closed instead
    if (await hasAnyReview(query, paperId)) {
      return errorResult(400, "Paper has reviewers, close it instead");
    }

    if (!existing.is_withdrawn) {
      await withdrawPaper(query, paperId);
    }

    return { statusCode: 200, body: { paperID: paperId } };
  } catch (err) {
    console.error("withdrawPaperCore failed", err);
    return errorResult(500, `Failed to withdraw paper: ${err}`);
  }
}

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const result = await withdrawPaperCore(
    event.pathParameters?.paperID,
    getUserID(event),
    realQuery,
  );
  return buildResponse(result.statusCode, result.body);
};
