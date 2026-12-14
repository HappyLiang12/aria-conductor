package io.aria.conductor.execution.workflow.dsl;

final class YamlFixtures {

    private YamlFixtures() {
    }

    static String fullWorkflow() {
        return """
                slug: quote-to-order
                name: Quote to Order
                description: PA quote workflow
                category: PA
                version: 1
                entry: intake
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                    description: Customer name
                  - name: priority
                    type: ENUM
                    required: false
                    default: normal
                    options: [normal, urgent]
                nodes:
                  - id: intake
                    kind: AGENT
                    agent: pa-specialist
                    prompt: Collect the customer request
                    next: draft-quote
                  - id: draft-quote
                    kind: TOOL
                    tool: quote.create
                    next: review
                  - id: review
                    kind: GATE
                    gate:
                      mode: SELECT_OPTION
                      options: [approve, revise]
                    routes:
                      - when: decision == "approve"
                        goto: deliver
                      - when: decision == "revise"
                        goto: draft-quote
                        max_attempts: 3
                        on_exhausted: END
                  - id: deliver
                    kind: REPORT
                    report: quote-summary
                    next: notify
                  - id: notify
                    kind: PARALLEL
                    parallel:
                      branches:
                        - name: email
                          nodes: [send-email]
                        - name: crm
                          nodes: [sync-crm]
                    next: END
                  - id: send-email
                    kind: TOOL
                    tool: email.send
                    next: END
                  - id: sync-crm
                    kind: SUBWORKFLOW
                    subworkflow: crm-sync
                    next: END
                  - id: standalone-form
                    kind: GATE
                    gate:
                      mode: INPUT_FORM
                      fields:
                        - name: notes
                          type: STRING
                          required: false
                    next: END
                """;
    }

    static String cycleWithCamelCaseAliases() {
        return """
                slug: alias-cycle
                name: Alias Cycle
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == "reject"
                        goto: review
                        maxAttempts: 2
                        onExhausted: END
                """;
    }
}
