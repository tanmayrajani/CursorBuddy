import { describe, expect, it } from "vitest";
import { rankKnowledgeBaseArticles, type KnowledgeBaseArticle } from "../src/knowledge-base";

describe("knowledge base retrieval", () => {
  it("ranks subsection-specific receipt guidance above generic receipt inbox content", () => {
    const articles: KnowledgeBaseArticle[] = [
      {
        url: "https://example.com/manage-reimbursement-receipts",
        title: "Manage Reimbursement Receipts Using Receipt Inbox",
        module: "Airbase by Paylocity Expense",
        breadcrumbs: [
          "Home",
          "Airbase by Paylocity Expense",
          "Manage Reimbursement Receipts Using Receipt Inbox",
        ],
        action_labels: ["Pending Receipts", "Added To Report", "Archived Receipts"],
        search_terms: ["archived receipts", "receipt inbox", "reimbursement receipts"],
        sections: [
          {
            heading: "Archived Receipts",
            parents: ["Manage Reimbursement Receipts Using Receipt Inbox"],
            navigation_clues: [
              "Archived Reimbursement receipts are listed under the Archived Receipts tab.",
            ],
          },
        ],
      },
      {
        url: "https://example.com/overview",
        title: "Overview of Receipt Inbox",
        module: "More From Airbase",
        breadcrumbs: ["Home", "More From Airbase", "Overview of Receipt Inbox"],
        search_terms: ["receipt inbox", "receipts"],
        sections: [
          {
            heading: "Overview",
            navigation_clues: [
              "Receipt Inbox stores receipts for virtual cards, physical cards, and expense reports.",
            ],
          },
        ],
      },
    ];

    const matches = rankKnowledgeBaseArticles(
      articles,
      {
        sessionId: "session-1",
        transcript: "where can i find archived receipts",
      },
      2
    );

    expect(matches).toHaveLength(2);
    expect(matches[0]?.article.title).toBe(
      "Manage Reimbursement Receipts Using Receipt Inbox"
    );
    expect(matches[0]?.relevantSections[0]?.heading).toBe("Archived Receipts");
    expect(matches[0]?.matchedTerms).toContain("archived receipts");
  });
});
