import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { query } from "../db";
import { getUserID } from "../auth";
import { buildResponse } from "../response-builder";
import type { AccountRole } from "./setup-account";

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  const userID = getUserID(event);
  if (!userID) {
    return buildResponse(401, { error: "Unauthorized" });
  }

  const result = await getAccountAccess({ userID });

  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export interface GetAccountAccessArgs {
  userID: string;
}

export interface GetAccountAccessResult {
  statusCode: number;
  role: AccountRole;
  name: string | null;
  email: string | null;
}

export interface GetAccountAccessError {
  statusCode: number;
  error: string;
}

interface UserRow {
  name: string | null;
  email: string | null;
}

export async function getAccountAccess(
  args: GetAccountAccessArgs,
): Promise<GetAccountAccessResult | GetAccountAccessError> {
  try {
    const userResult = await query<UserRow>(
      `SELECT name, email FROM users WHERE id = $1`,
      [args.userID],
    );

    if (userResult.rowCount === 0) {
      return {
        statusCode: 404,
        error: "Account does not exist yet. Finish sign-up",
      };
    }

    const roleResult = await query<{
      is_rubric_designer: boolean;
      is_journal_designer: boolean;
    }>(
      `SELECT
         EXISTS (SELECT 1 FROM rubric_designers WHERE id = $1) AS is_rubric_designer,
         EXISTS (SELECT 1 FROM journal_designers WHERE id = $1) AS is_journal_designer`,
      [args.userID],
    );
    const { is_rubric_designer, is_journal_designer } = roleResult.rows[0];

    // Account exists but never finished choosing a role: same as not having signed up
    if (!is_rubric_designer && !is_journal_designer) {
      return {
        statusCode: 404,
        error: "Account does not exist yet. Finish sign-up",
      };
    }

    const role: AccountRole = is_journal_designer
      ? "journal_designer"
      : "rubric_designer";

    return {
      statusCode: 200,
      role,
      name: userResult.rows[0].name,
      email: userResult.rows[0].email,
    };
  } catch (err) {
    console.error("getAccountAccess failed", err);
    return {
      statusCode: 500,
      error: "Failed to get account access",
    };
  }
}
