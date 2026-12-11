import { saveReviewAnswers } from "../lambda/reviews/save-review";
import { query } from "../lambda/db";
import { describeWithDatabase, IDS } from "./db/describe-with-database";

/** PIN of review1 (completed) in test-data.sql */
const REVIEW1_PIN = "482913";

/** PIN of review2 (in progress, 5 of 10 answered) in test-data.sql */
const REVIEW2_PIN = "730561";

/** A valid UUID that no review has */
const MISSING_ID = "66666666-0000-4000-8000-0000000000ff";

/** An unstarted review on journal1Issue1Paper2 using rubric1, see `createUnstartedReview` */
const UNSTARTED_ID = "66666666-0000-4000-8000-000000000003";
const UNSTARTED_PIN = "123456";

const SUCCESS = {
  statusCode: 200,
  message: "Review answers saved successfully.",
};
const INCORRECT_PIN = {
  statusCode: 403,
  error: "Incorrect PIN or invalid review.",
};
const ALREADY_COMPLETED = {
  statusCode: 400,
  error: "This review has already been completed.",
};
const INVALID_QUESTION = {
  statusCode: 400,
  error: "Invalid rubric question.",
};
const DUPLICATE_QUESTION = {
  statusCode: 400,
  error: "Cannot pass same question more than once",
};

type Answer = Parameters<typeof saveReviewAnswers>[0]["answers"][number];

/** A row of rubric_answers, in the same shape as an `Answer` */
interface AnswerRow {
  questionSection: number;
  questionIndex: number;
  score: number | null;
  reasoning: string | null;
}

/**
 * Inserts an unstarted review (not completed, no answers) of journal1Issue1Paper2 using
 * rubric1 (5 sections with 2 questions each). Both reviews in test-data.sql have answers.
 */
async function createUnstartedReview(): Promise<void> {
  await query(
    `INSERT INTO reviews (id, rubric_id, paper_id, reviewer_name, reviewer_email, pin, completed, due_date)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'Jordan Reviewer', 'jordan@example.com', $4, false, '2030-01-01T23:59:59Z')`,
    [UNSTARTED_ID, IDS.rubric1, IDS.journal1Issue1Paper2, UNSTARTED_PIN],
  );
}

/** Returns the answers of the review with ID `reviewID`, ordered by section then index */
async function getAnswers(reviewID: string): Promise<AnswerRow[]> {
  const { rows } = await query(
    `SELECT rubric_question_section AS "questionSection",
            rubric_question_index AS "questionIndex",
            score::int AS score,
            reasoning
     FROM rubric_answers
     WHERE review_id = $1::uuid
     ORDER BY rubric_question_section, rubric_question_index`,
    [reviewID],
  );
  return rows;
}

/**
 * Returns the answer to question (`section`, `index`) of the review with ID `reviewID`,
 * or undefined if there is no row for it
 */
async function getAnswer(
  reviewID: string,
  section: number,
  index: number,
): Promise<AnswerRow | undefined> {
  return (await getAnswers(reviewID)).find(
    (a) => a.questionSection === section && a.questionIndex === index,
  );
}

/** Sorts answers the same way `getAnswers` does */
function sorted(answers: Answer[]): AnswerRow[] {
  return [...answers].sort(
    (a, b) =>
      a.questionSection - b.questionSection ||
      a.questionIndex - b.questionIndex,
  );
}

describeWithDatabase("saveReviewAnswers", () => {
  beforeEach(createUnstartedReview);

  // Success

  it.each<{ name: string; answers: Answer[] }>([
    {
      name: "a single question in section 1",
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 4,
          reasoning: "Most key prior work is cited.",
        },
      ],
    },
    {
      name: "a single question in section 3",
      answers: [
        {
          questionSection: 3,
          questionIndex: 2,
          score: 2,
          reasoning: "Major steps of the protocol are missing.",
        },
      ],
    },
    {
      name: "2 questions in the same section",
      answers: [
        {
          questionSection: 2,
          questionIndex: 1,
          score: 5,
          reasoning: "Every material has a product number.",
        },
        {
          questionSection: 2,
          questionIndex: 2,
          score: 3,
          reasoning: "Explant age is not given.",
        },
      ],
    },
    {
      name: "2 questions in different sections",
      answers: [
        {
          questionSection: 1,
          questionIndex: 2,
          score: 5,
          reasoning: "Hypothesis is clearly stated.",
        },
        {
          questionSection: 4,
          questionIndex: 1,
          score: 1,
          reasoning: "Replicates are not reported.",
        },
      ],
    },
    {
      name: "3 questions not in order",
      answers: [
        {
          questionSection: 5,
          questionIndex: 2,
          score: 4,
          reasoning: "Most raw data is available.",
        },
        {
          questionSection: 1,
          questionIndex: 1,
          score: 3,
          reasoning: "Some citations are not relevant.",
        },
        {
          questionSection: 3,
          questionIndex: 1,
          score: 2,
          reasoning: "Light and temperature are not given.",
        },
      ],
    },
  ])("saves answers to $name", async ({ answers }) => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers,
    });

    expect(result).toEqual(SUCCESS);
    expect(await getAnswers(UNSTARTED_ID)).toEqual(sorted(answers));
  });

  it("keeps answers from earlier calls when saving one question at a time", async () => {
    const first: Answer = {
      questionSection: 2,
      questionIndex: 2,
      score: 4,
      reasoning: "Cultivar is named; one minor gap.",
    };
    const second: Answer = {
      questionSection: 4,
      questionIndex: 2,
      score: 5,
      reasoning: "Statistics are appropriate and described.",
    };

    const firstResult = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [first],
    });
    expect(firstResult).toEqual(SUCCESS);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([first]);

    const secondResult = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [second],
    });
    expect(secondResult).toEqual(SUCCESS);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([first, second]);
  });

  it("does not change answers on other reviews", async () => {
    const review1Before = await getAnswers(IDS.review1);
    const review2Before = await getAnswers(IDS.review2);

    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 1,
          reasoning: "No citations.",
        },
      ],
    });

    expect(result).toEqual(SUCCESS);
    expect(await getAnswers(IDS.review1)).toEqual(review1Before);
    expect(await getAnswers(IDS.review2)).toEqual(review2Before);
  });

  it("overwrites an existing answer instead of adding another", async () => {
    // review2 has (1, 1) scored 3
    const before = await getAnswers(IDS.review2);
    const updated: Answer = {
      questionSection: 1,
      questionIndex: 1,
      score: 5,
      reasoning: "On a second read, the gap is clearly established.",
    };

    const result = await saveReviewAnswers({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
      answers: [updated],
    });

    expect(result).toEqual(SUCCESS);
    expect(await getAnswers(IDS.review2)).toEqual(
      before.map((a) =>
        a.questionSection === 1 && a.questionIndex === 1 ? updated : a,
      ),
    );
  });

  it("overwrites an existing answer and adds a new one in the same call", async () => {
    // review2 has (2, 2) answered, but not (4, 1)
    const before = await getAnswers(IDS.review2);
    const updated: Answer = {
      questionSection: 2,
      questionIndex: 2,
      score: 1,
      reasoning: "Neither test is actually reported.",
    };
    const added: Answer = {
      questionSection: 4,
      questionIndex: 1,
      score: 3,
      reasoning: "Only two independent repeats.",
    };

    const result = await saveReviewAnswers({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
      answers: [added, updated],
    });

    expect(result).toEqual(SUCCESS);
    expect(await getAnswers(IDS.review2)).toEqual(
      sorted([
        ...before.filter(
          (a) => !(a.questionSection === 2 && a.questionIndex === 2),
        ),
        updated,
        added,
      ]),
    );
  });

  it("un-answers a previously answered question when given a null score", async () => {
    // review2 has (1, 2) scored 2
    const result = await saveReviewAnswers({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
      answers: [
        { questionSection: 1, questionIndex: 2, score: null, reasoning: null },
      ],
    });

    expect(result).toEqual(SUCCESS);
    // Either the row is gone or its score is NULL
    expect((await getAnswer(IDS.review2, 1, 2))?.score ?? null).toBeNull();

    // The other 4 answers are untouched
    const others = (await getAnswers(IDS.review2)).filter(
      (a) => a.score !== null,
    );
    expect(others).toHaveLength(4);
    expect(await getAnswer(IDS.review2, 1, 1)).toMatchObject({ score: 3 });
  });

  it("leaves a question unanswered when given a null score for a new question", async () => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [
        { questionSection: 2, questionIndex: 1, score: null, reasoning: null },
      ],
    });

    expect(result).toEqual(SUCCESS);
    expect((await getAnswer(UNSTARTED_ID, 2, 1))?.score ?? null).toBeNull();
  });

  it("saves a score with null reasoning", async () => {
    const answer: Answer = {
      questionSection: 5,
      questionIndex: 1,
      score: 4,
      reasoning: null,
    };

    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [answer],
    });

    expect(result).toEqual(SUCCESS);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([answer]);
  });

  it("un-answers one question while answering another in the same call", async () => {
    // review2 has (3, 1) scored 2, but not (3, 2)
    const added: Answer = {
      questionSection: 3,
      questionIndex: 2,
      score: 4,
      reasoning: "One minor control is missing.",
    };

    const result = await saveReviewAnswers({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
      answers: [
        { questionSection: 3, questionIndex: 1, score: null, reasoning: null },
        added,
      ],
    });

    expect(result).toEqual(SUCCESS);
    expect((await getAnswer(IDS.review2, 3, 1))?.score ?? null).toBeNull();
    expect(await getAnswer(IDS.review2, 3, 2)).toEqual(added);
  });

  it.each([
    {
      name: "a review with no answers",
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
    },
    { name: "a review in progress", reviewID: IDS.review2, pin: REVIEW2_PIN },
  ])(
    "returns 200 and changes nothing for empty answers on $name",
    async ({ reviewID, pin }) => {
      const before = await getAnswers(reviewID);

      const result = await saveReviewAnswers({ reviewID, pin, answers: [] });

      expect(result).toEqual(SUCCESS);
      expect(await getAnswers(reviewID)).toEqual(before);
    },
  );

  // Failure

  it("returns 403 when the review does not exist", async () => {
    const result = await saveReviewAnswers({
      reviewID: MISSING_ID,
      pin: UNSTARTED_PIN,
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 5,
          reasoning: "All key prior work is cited.",
        },
      ],
    });

    expect(result).toEqual(INCORRECT_PIN);
    expect(await getAnswers(MISSING_ID)).toEqual([]);
  });

  it("returns 403 when using another review's PIN", async () => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: REVIEW2_PIN,
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 5,
          reasoning: "All key prior work is cited.",
        },
      ],
    });

    expect(result).toEqual(INCORRECT_PIN);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([]);
  });

  it.each<{ name: string; answers: Answer[] }>([
    {
      name: "the same answer is sent twice",
      answers: [
        { questionSection: 2, questionIndex: 1, score: 4, reasoning: "Same." },
        { questionSection: 2, questionIndex: 1, score: 4, reasoning: "Same." },
      ],
    },
    {
      name: "the same question is sent twice with different answers",
      answers: [
        { questionSection: 2, questionIndex: 1, score: 4, reasoning: "First." },
        {
          questionSection: 2,
          questionIndex: 1,
          score: 2,
          reasoning: "Second.",
        },
      ],
    },
    {
      name: "a question is sent twice among other valid answers",
      answers: [
        { questionSection: 1, questionIndex: 1, score: 5, reasoning: "Good." },
        { questionSection: 3, questionIndex: 2, score: 3, reasoning: "Okay." },
        { questionSection: 5, questionIndex: 1, score: 2, reasoning: "Weak." },
        { questionSection: 1, questionIndex: 1, score: 1, reasoning: "Bad." },
      ],
    },
    {
      name: "a question is sent twice, once with a null score",
      answers: [
        { questionSection: 4, questionIndex: 2, score: 4, reasoning: "Fine." },
        { questionSection: 4, questionIndex: 2, score: null, reasoning: null },
      ],
    },
  ])("returns 400 and saves nothing when $name", async ({ answers }) => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers,
    });

    expect(result).toEqual(DUPLICATE_QUESTION);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([]);
  });

  it("returns 400 and changes nothing when an existing answer is sent twice", async () => {
    // review2 has (1, 1) scored 3
    const before = await getAnswers(IDS.review2);

    const result = await saveReviewAnswers({
      reviewID: IDS.review2,
      pin: REVIEW2_PIN,
      answers: [
        { questionSection: 1, questionIndex: 1, score: 5, reasoning: "First." },
        {
          questionSection: 1,
          questionIndex: 1,
          score: 1,
          reasoning: "Second.",
        },
      ],
    });

    expect(result).toEqual(DUPLICATE_QUESTION);
    expect(await getAnswers(IDS.review2)).toEqual(before);
  });

  it("returns 403 when the PIN is incorrect", async () => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: "999999",
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 5,
          reasoning: "All key prior work is cited.",
        },
      ],
    });

    expect(result).toEqual(INCORRECT_PIN);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([]);
  });

  it("returns 400 when the review has already been completed", async () => {
    const before = await getAnswers(IDS.review1);

    const result = await saveReviewAnswers({
      reviewID: IDS.review1,
      pin: REVIEW1_PIN,
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 1,
          reasoning: "Changed my mind.",
        },
      ],
    });

    expect(result).toEqual(ALREADY_COMPLETED);
    expect(await getAnswers(IDS.review1)).toEqual(before);
  });

  it.each<{ name: string; answers: Answer[] }>([
    {
      name: "the section does not exist",
      answers: [
        {
          questionSection: 6,
          questionIndex: 1,
          score: 3,
          reasoning: "Section 6?",
        },
      ],
    },
    {
      name: "the question index does not exist in the section",
      answers: [
        {
          questionSection: 1,
          questionIndex: 3,
          score: 3,
          reasoning: "Question 3?",
        },
      ],
    },
    {
      name: "the question index is 0",
      answers: [
        {
          questionSection: 1,
          questionIndex: 0,
          score: 3,
          reasoning: "Question 0?",
        },
      ],
    },
    {
      name: "the first of 2 answers is invalid",
      answers: [
        {
          questionSection: 7,
          questionIndex: 2,
          score: 3,
          reasoning: "Section 7?",
        },
        {
          questionSection: 2,
          questionIndex: 1,
          score: 4,
          reasoning: "One growth regulator is missing a product number.",
        },
      ],
    },
    {
      name: "the last of 3 answers is invalid",
      answers: [
        {
          questionSection: 1,
          questionIndex: 1,
          score: 5,
          reasoning: "All key prior work is cited.",
        },
        {
          questionSection: 3,
          questionIndex: 2,
          score: 4,
          reasoning: "Minor clarification needed.",
        },
        {
          questionSection: 4,
          questionIndex: 5,
          score: 2,
          reasoning: "Question 5?",
        },
      ],
    },
  ])("returns 400 and saves nothing when $name", async ({ answers }) => {
    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers,
    });

    expect(result).toEqual(INVALID_QUESTION);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([]);
  });

  it("returns 400 for a question that only exists in another rubric", async () => {
    // Give rubric2 a section 3 question 3. The review uses rubric1, which does not have it
    await query(
      `INSERT INTO rubric_questions (rubric_id, section, index, question, score_explanations)
       VALUES ($1::uuid, 3, 3, 'Extra question', '5 = good; 1 = bad')`,
      [IDS.rubric2],
    );

    const result = await saveReviewAnswers({
      reviewID: UNSTARTED_ID,
      pin: UNSTARTED_PIN,
      answers: [
        {
          questionSection: 3,
          questionIndex: 3,
          score: 3,
          reasoning: "Only in rubric 2.",
        },
      ],
    });

    expect(result).toEqual(INVALID_QUESTION);
    expect(await getAnswers(UNSTARTED_ID)).toEqual([]);
  });
});
