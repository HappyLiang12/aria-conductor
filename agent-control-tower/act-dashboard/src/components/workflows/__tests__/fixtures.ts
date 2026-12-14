/** Shared workflow YAML for the graph/board suites. */
export const QUOTE_YAML = `slug: quote-to-order
name: Quote to Order
category: PA
entry: intake
nodes:
  - id: intake
    kind: AGENT
    title: Intake
    prompt: Collect the request
    next: review
  - id: review
    kind: GATE
    title: Review
    gate:
      mode: APPROVE_REJECT
    routes:
      - when: decision == "approve"
        goto: deliver
  - id: deliver
    kind: REPORT
    title: Deliver
    report: quote-summary
    next: END
`;
