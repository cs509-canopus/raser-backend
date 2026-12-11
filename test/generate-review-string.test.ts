import {
  generateReviewString,
  GenerateReviewStringArgs,
} from "../lambda/reviews/shared/generate-review-string";

const testReview: GenerateReviewStringArgs = {
  paperName: "Effect of Biochar Amendment on Tomato Yield in Sandy Soils",
  reviewerName: "Jordan Lee",
  rubricTitle: "Experimental Research Paper Review Rubric",
  highQualityThreshold: 60,
  lowQualityThreshold: 40,
  sections: [
    {
      title: "Introduction",
      questions: [
        {
          question: "Is the research question clearly stated?",
          givenScore: 4,
          explanations:
            "The research question is stated in the first paragraph, but the hypothesis could be more specific.",
        },
        {
          question: "Is the background literature relevant and current?",
          givenScore: 5,
          explanations:
            "Cites recent and foundational work on biochar and soil water retention.",
        },
        {
          question: "Is the motivation for the study convincing?",
          givenScore: 3,
          explanations:
            "The paper explains why sandy soils matter, but not why tomatoes in particular.",
        },
      ],
    },
    {
      title: "Materials & Sourcing",
      questions: [
        {
          question:
            "Are all materials described in enough detail to obtain them?",
          givenScore: 3,
          explanations:
            "The biochar supplier is named, but the feedstock and pyrolysis temperature are not.",
        },
        {
          question: "Are the sources of biological materials documented?",
          givenScore: 4,
          explanations:
            "The tomato cultivar and seed supplier are listed; seed lot numbers are missing.",
        },
        {
          question: "Is the soil collection and preparation described?",
          givenScore: 2,
          explanations:
            "The collection site is vague, and sieving and drying steps are not described.",
        },
      ],
    },
    {
      title: "Methodology & Reproducibility",
      questions: [
        {
          question:
            "Is the experimental design appropriate for the research question?",
          givenScore: 4,
          explanations:
            "A randomized complete block design with a control fits this question well.",
        },
        {
          question:
            "Could another lab reproduce the procedure from the description?",
          givenScore: 3,
          explanations:
            "Irrigation volumes are given, but the watering schedule is ambiguous.",
        },
        {
          question: "Are measurement methods and instruments specified?",
          givenScore: 3,
          explanations:
            "Yield measurement is clear; the soil moisture sensor model is not stated.",
        },
      ],
    },
    {
      title: "Replication, Risk of Bias & Statistics",
      questions: [
        {
          question: "Is the sample size adequate and justified?",
          givenScore: 2,
          explanations:
            "Only 4 replicates per treatment, with no power analysis.",
        },
        {
          question:
            "Were steps taken to reduce bias (randomization, blinding)?",
          givenScore: 3,
          explanations:
            "Plots were randomized, but the people harvesting were not blinded to treatment.",
        },
        {
          question:
            "Are the statistical tests appropriate and correctly reported?",
          givenScore: 4,
          explanations:
            "ANOVA with Tukey post-hoc is appropriate; effect sizes would strengthen it.",
        },
      ],
    },
    {
      title: "Reporting & Transparency",
      questions: [
        {
          question:
            "Are results reported completely, including negative findings?",
          givenScore: 4,
          explanations:
            "Reports the non-significant effect at the lowest biochar rate.",
        },
        {
          question: "Is the raw data or code available?",
          givenScore: 3,
          explanations:
            "Data is 'available on request' rather than in a public repository.",
        },
        {
          question: "Are limitations and conflicts of interest disclosed?",
          givenScore: 5,
          explanations:
            "A thorough limitations section and a clear funding statement are included.",
        },
      ],
    },
  ],
};

describe("generateReviewString", () => {
  it("produces correct output for testReview", () => {
    const result = generateReviewString(testReview);
    const parsed = JSON.parse(result);

    expect(parsed.maxScore).toBe(75);
    expect(parsed.givenScore).toBe(52);
    expect(parsed.quality).toBe("medium");
    expect(parsed.sections[0].givenScore).toBe(12);
    expect(parsed.sections[1].givenScore).toBe(9);
    expect(parsed.sections[2].givenScore).toBe(10);
    expect(parsed.sections[3].givenScore).toBe(9);
    expect(parsed.sections[4].givenScore).toBe(12);
  });
});
