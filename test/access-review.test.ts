import type { APIGatewayProxyEvent } from "aws-lambda";
import { query } from "../lambda/db";
import { accessReview, handler } from "../lambda/reviews/access-review";
import { buildResponse } from "../lambda/response-builder";

jest.mock("../lambda/db", () => ({
  query: jest.fn(),
}));

jest.mock("../lambda/response-builder", () => ({
  buildResponse: jest.fn((status, body) => ({
    statusCode: status,
    body: JSON.stringify(body),
  })),
}));

const mockQuery = jest.mocked(query);
const mockBuildResponse = jest.mocked(buildResponse);

const validReviewID = "123e4567-e89b-42d3-a456-426614174000";
const successPin = "123456";
const incorrectPin = "999999";

const mockReview = {
  id: validReviewID,
  rubric_id: "a1b2c3d4-e5f6-4789-a123-456789abcdef",
  paper_id: "b2c3d4e5-f6a7-4890-b123-56789abcdef0",
  pin: "123456",
  completed: false,
  rubric_title: "Test Rubric",
  paper_title: "Test Paper",
};

const mockQuestions = [
  {
    section: 1,
    index: 0,
    question: "Is the introduction clear?",
    score_explanations: JSON.stringify(["Unclear", "Somewhat clear", "Clear"]),
  },
  {
    section: 1,
    index: 1,
    question: "Is the motivation stated?",
    score_explanations: "Not stated\nStated",
  },
  {
    section: 2,
    index: 0,
    question: null,
    score_explanations: null,
  },
];

const mockAnswers = [
  {
    rubric_question_section: 1,
    rubric_question_index: 0,
    score: "5",
    reasoning: "Excellent response",
  },
  {
    rubric_question_section: 1,
    rubric_question_index: 1,
    score: "3",
    reasoning: "Needs improvement",
  },
  {
    rubric_question_section: 2,
    rubric_question_index: 0,
    score: null,
    reasoning: null,
  },
];

function createEvent(
  pathParameters: Record<string, string> | null = {
    reviewID: validReviewID,
  },
  body: string | null = JSON.stringify({ pin: "123456" }),
): APIGatewayProxyEvent {
  return {
    pathParameters,
    body,
  } as APIGatewayProxyEvent;
}

describe("accessReview", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("returns 404 when the review does not exist", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 0,
      rows: [],
    } as never);

    const result = await accessReview({
      reviewID: validReviewID,
      pin: "123456",
    });

    expect(result).toEqual({
      statusCode: 404,
      error: `Review not found: ${validReviewID}`,
    });

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test("returns 403 when the PIN is incorrect", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [mockReview],
    } as never);

    const result = await accessReview({
      reviewID: validReviewID,
      pin: incorrectPin,
    });

    expect(result).toEqual({
      statusCode: 403,
      error: "Incorrect pin",
    });

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test("successfully accesses a review when the PIN matches", async () => {
    mockQuery
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [mockReview],
      } as never)
      .mockResolvedValueOnce({
        rowCount: 3,
        rows: mockQuestions,
      } as never)
      .mockResolvedValueOnce({
        rowCount: 3,
        rows: mockAnswers,
      } as never);

    const result = await accessReview({
      reviewID: validReviewID,
      pin: successPin,
    });

    expect(result).toEqual({
      statusCode: 200,
      reviewID: validReviewID,
      rubricID: "a1b2c3d4-e5f6-4789-a123-456789abcdef",
      paperID: "b2c3d4e5-f6a7-4890-b123-56789abcdef0",
      pin: "123456",
      completed: false,
      paperTitle: "Test Paper",
      rubric: {
        title: "Test Rubric",
        questions: [
          {
            section: 1,
            index: 0,
            question: "Is the introduction clear?",
            scoreExplanations: ["Unclear", "Somewhat clear", "Clear"],
          },
          {
            section: 1,
            index: 1,
            question: "Is the motivation stated?",
            scoreExplanations: ["Not stated", "Stated"],
          },
          {
            section: 2,
            index: 0,
            question: null,
            scoreExplanations: [],
          },
        ],
      },
      answers: [
        {
          questionSection: 1,
          questionIndex: 0,
          score: 5,
          reasoning: "Excellent response",
        },
        {
          questionSection: 1,
          questionIndex: 1,
          score: 3,
          reasoning: "Needs improvement",
        },
        {
          questionSection: 2,
          questionIndex: 0,
          score: null,
          reasoning: null,
        },
      ],
    });

    expect(mockQuery).toHaveBeenCalledTimes(3);
  });

  test("returns 500 when the database query fails", async () => {
    const consoleSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    mockQuery.mockRejectedValueOnce(new Error("Database error"));

    const result = await accessReview({
      reviewID: validReviewID,
      pin: "123456",
    });

    expect(result).toEqual({
      statusCode: 500,
      error: "Failed to access review",
    });

    consoleSpy.mockRestore();
  });
});

describe("handler", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("returns 400 when the request body contains invalid JSON", async () => {
    const event = createEvent({ reviewID: validReviewID }, "invalid json");

    const result = await handler(event);

    expect(result.statusCode).toBe(400);

    expect(JSON.parse(result.body!)).toEqual({
      error: "Invalid JSON Body",
    });
  });

  test("returns 400 when the reviewID is invalid", async () => {
    const event = createEvent(
      { reviewID: "invalid-ID" },
      JSON.stringify({ pin: "123456" }),
    );

    const result = await handler(event);

    expect(result.statusCode).toBe(400);

    expect(JSON.parse(result.body!).error).toBe("Input error");

    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("successfully accesses a review through the handler", async () => {
    mockQuery
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [mockReview],
      } as never)
      .mockResolvedValueOnce({
        rowCount: 3,
        rows: mockQuestions,
      } as never)
      .mockResolvedValueOnce({
        rowCount: 3,
        rows: mockAnswers,
      } as never);

    const event = createEvent();

    const result = await handler(event);

    expect(result.statusCode).toBe(200);

    expect(mockQuery).toHaveBeenCalledTimes(3);

    expect(mockBuildResponse).toHaveBeenCalledWith(
      200,
      expect.objectContaining({
        reviewID: validReviewID,
        rubricID: "a1b2c3d4-e5f6-4789-a123-456789abcdef",
        paperID: "b2c3d4e5-f6a7-4890-b123-56789abcdef0",
        paperTitle: "Test Paper",
        rubric: expect.objectContaining({ title: "Test Rubric" }),
      }),
    );
  });

  test("returns an error when the review does not exist", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 0,
      rows: [],
    } as never);

    const event = createEvent();

    const result = await handler(event);

    expect(result.statusCode).toBe(404);
  });

  test("returns an error when the PIN does not match", async () => {
    mockQuery.mockResolvedValueOnce({
      rowCount: 1,
      rows: [mockReview],
    } as never);

    const event = createEvent(
      { reviewID: validReviewID },
      JSON.stringify({ pin: "999999" }),
    );

    const result = await handler(event);

    expect(result.statusCode).toBe(403);
  });
});
