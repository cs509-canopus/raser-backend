import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { withTransaction } from "../db";
import { getUserID } from "../auth";
import { ensureJournalDesigner, ensureRubricDesigner } from "../users";
import { buildResponse } from "../response-builder";
import { validate } from "../validation";
import * as z from "zod";

const bodySchema = z.object({
  role: z.enum(["journal_designer", "rubric_designer"]),
  name: z.string().optional(),
  email: z.email(),
});

export const handler = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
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

  if (bodyErrors) {
    return buildResponse(400, {
      error: "Input error",
      bodyErrors,
    });
  }

  const userID = getUserID(event);
  if (!userID) {
    return buildResponse(401, { error: "Unauthorized" });
  }

  const result = await setupAccount({
    userID,
    role: validatedBody.role,
    name: validatedBody.name,
    email: validatedBody.email,
  });

  const { statusCode, ...body } = result;
  return buildResponse(statusCode, body);
};

export type AccountRole = "journal_designer" | "rubric_designer";

export interface SetupAccountArgs {
  userID: string;
  role: AccountRole;
  name?: string;
  email: string;
}

export interface SetupAccountResult {
  statusCode: number;
  role: AccountRole;
  name: string | null;
  email: string;
}

export interface SetupAccountError {
  statusCode: number;
  error: string;
}

export async function setupAccount(
  args: SetupAccountArgs,
): Promise<SetupAccountResult | SetupAccountError> {
  try {
    return await withTransaction(async (client) => {
      if (args.role === "journal_designer") {
        await ensureJournalDesigner(client, args.userID);
      } else {
        await ensureRubricDesigner(client, args.userID);
      }

      await client.query(
        `UPDATE users SET name = $2, email = $3 WHERE id = $1`,
        [args.userID, args.name ?? null, args.email],
      );

      return {
        statusCode: 200,
        role: args.role,
        name: args.name ?? null,
        email: args.email,
      };
    });
  } catch (err) {
    console.error("setupAccount failed", err);
    return {
      statusCode: 500,
      error: "Failed to set up account",
    };
  }
}
