package io.aria.conductor.app.starter;

import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * Seeds three heterogeneous starter workflows on first boot: a personal-assistant
 * brief, a homelab SDD/UAT loop, and a 3D-print factory loop. Each is a validated
 * declarative YAML document published ACTIVE; the seed is idempotent per slug and
 * a failure seeds nothing rather than aborting application startup.
 */
@Slf4j
@Component
public class StarterWorkflowInitializer {

    record Starter(String slug, String name, String description,
                   WorkflowDefinition.Category category, String yaml) {
    }

    static final List<Starter> STARTERS = List.of(
            new Starter("pa-daily-brief", "PA Daily Brief",
                    "Gather the overnight inbox, calendar and task context, draft the morning "
                            + "brief, and hold it for the operator's review.",
                    WorkflowDefinition.Category.PA, """
                            slug: pa-daily-brief
                            name: PA Daily Brief
                            description: Gather context, draft the morning brief, review it.
                            category: PA
                            entry: gather_context
                            inputs:
                              - name: focus
                                type: STRING
                                required: false
                                description: What the brief should emphasize today
                            nodes:
                              - id: gather_context
                                kind: AGENT
                                title: Gather context
                                agent: inbox
                                prompt: "Gather the overnight inbox, calendar and task context. Focus: {{inputs.focus}}"
                                next: morning_brief
                              - id: morning_brief
                                kind: REPORT
                                title: Morning brief
                                report: morning-brief
                                prompt: "<h1>Morning brief</h1><p>Context gathered for {{inputs.focus}}</p>"
                                next: review_brief
                              - id: review_brief
                                kind: GATE
                                title: Review the brief
                                prompt: "Review the morning brief before it is delivered."
                                gate:
                                  mode: APPROVE_REJECT
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: END
                                  - when: decision == 'REJECTED'
                                    goto: END
                            """),
            new Starter("sdd-homelab-uat", "SDD Homelab UAT",
                    "Develop in the sandbox, deploy to homelab UAT, let QA verify (retrying development "
                            + "up to three times), escalate to the operator when QA keeps failing, "
                            + "and merge only through the operator gate.",
                    WorkflowDefinition.Category.DEV, """
                            slug: sdd-homelab-uat
                            name: SDD Homelab UAT
                            description: Sandbox development, UAT deploy, QA verification, merge gate.
                            category: DEV
                            entry: sandbox_dev
                            inputs:
                              - name: task
                                type: STRING
                                required: true
                                description: "What feature or bug fix should be implemented?"
                              - name: repo_url
                                type: STRING
                                required: false
                                description: "Target repository URL or owner/repo"
                              - name: branch
                                type: STRING
                                required: false
                                default: "main"
                                description: "Base branch to work from"
                            nodes:
                              - id: sandbox_dev
                                kind: AGENT
                                title: Develop in the sandbox
                                agent: dev
                                prompt: "Implement the requested change in the sandbox: {{inputs.task}} (repository: {{inputs.repo_url}}, base branch: {{inputs.branch}}). Address any QA feedback from the previous attempt: {{nodes.qa_verify.output.feedback}}"
                                next: deploy_uat
                              - id: deploy_uat
                                kind: TOOL
                                title: Verify UAT fleet readiness
                                tool: list_agents
                                next: qa_verify
                              - id: qa_verify
                                kind: AGENT
                                title: Verify on UAT
                                agent: qa
                                prompt: 'Verify {{inputs.task}} from {{inputs.repo_url}} on the UAT fleet. Return JSON {"verdict": "PASS" | "FAIL", "feedback": "..."}.'
                                routes:
                                  - when: output.verdict == 'FAIL'
                                    goto: sandbox_dev
                                    max_attempts: 3
                                    on_exhausted: escalate_gate
                                  - when: true
                                    goto: qa_report
                              - id: qa_report
                                kind: REPORT
                                title: QA summary
                                report: sdd-qa-summary
                                prompt: "<h1>SDD QA summary</h1><p><strong>Task:</strong> {{inputs.task}}</p><p><strong>Development output:</strong> {{nodes.sandbox_dev.output.text}}</p><p><strong>QA verdict:</strong> {{nodes.qa_verify.output.verdict}}</p><p><strong>QA feedback:</strong> {{nodes.qa_verify.output.feedback}}</p>"
                                next: merge_gate
                              - id: merge_gate
                                kind: GATE
                                title: Merge gate
                                prompt: "Review the change for {{inputs.task}}. QA feedback: {{nodes.qa_verify.output.feedback}}. QA report summary: {{nodes.qa_report.output.name}} (artifact {{nodes.qa_report.output.artifactId}}). Approve the merge or reject the change."
                                gate:
                                  mode: APPROVE_REJECT
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: END
                                  - when: decision == 'REJECTED'
                                    goto: sandbox_dev
                                    max_attempts: 3
                                    on_exhausted: END
                              - id: escalate_gate
                                kind: GATE
                                title: "QA retry limit reached — operator decision"
                                prompt: "QA still fails after three retries for {{inputs.task}}. Latest QA feedback: {{nodes.qa_verify.output.feedback}}. Approve to continue to the merge gate or reject to end the run."
                                gate:
                                  mode: APPROVE_REJECT
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: merge_gate
                                  - when: decision == 'REJECTED'
                                    goto: END
                            """),
            new Starter("factory-3d-print", "Factory 3D Print",
                    "Design the part, audit the geometry with the VLM (retrying CAD up to four times), "
                            + "let the operator preview it, and summarize the dispatch.",
                    WorkflowDefinition.Category.FACTORY, """
                            slug: factory-3d-print
                            name: Factory 3D Print
                            description: CAD design, VLM geometry audit, human preview, dispatch summary.
                            category: FACTORY
                            entry: cad_design
                            nodes:
                              - id: cad_design
                                kind: AGENT
                                title: Design the part
                                agent: dev
                                prompt: "Produce the parametric CAD model for the requested part."
                                next: vlm_geometry_audit
                              - id: vlm_geometry_audit
                                kind: AGENT
                                title: Audit the geometry
                                agent: qa
                                prompt: "Inspect the render and answer with verdict PASS or FAIL plus the reason."
                                routes:
                                  - when: output.verdict == 'FAIL'
                                    goto: cad_design
                                    max_attempts: 4
                                    on_exhausted: END
                                  - when: true
                                    goto: human_preview
                              - id: human_preview
                                kind: GATE
                                title: Human preview
                                prompt: "Preview the audited model before dispatch."
                                gate:
                                  mode: APPROVE_REJECT
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: dispatch_summary
                                  - when: decision == 'REJECTED'
                                    goto: END
                              - id: dispatch_summary
                                kind: REPORT
                                title: Dispatch summary
                                report: dispatch-summary
                                prompt: "<h1>Dispatch summary</h1><p>The model cleared the geometry audit and the human preview.</p>"
                                next: END
                            """));

    private final WorkflowDefinitionRepository definitions;
    private final WorkflowDefinitionService definitionService;

    public StarterWorkflowInitializer(WorkflowDefinitionRepository definitions,
                                      WorkflowDefinitionService definitionService) {
        this.definitions = definitions;
        this.definitionService = definitionService;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onApplicationReady() {
        try {
            seed();
        } catch (RuntimeException e) {
            log.error("starter workflow seeding failed; the next boot retries: {}", e.getMessage(), e);
        }
    }

    /** Seeds and publishes every starter whose slug has no revision yet. */
    public synchronized int seed() {
        int seeded = 0;
        for (Starter starter : STARTERS) {
            List<WorkflowDefinition> revisions =
                    definitions.findBySlugOrderByVersionDesc(starter.slug());
            if (!revisions.isEmpty() && !needsInputsUpgrade(starter, revisions)) {
                continue;
            }
            try {
                WorkflowDefinition draft = definitionService.createDraft(starter.slug(),
                        starter.name(), starter.description(), starter.category(),
                        starter.yaml(), WorkflowDefinition.CreatedBy.ARIA);
                definitionService.publish(draft.getId());
                seeded += 1;
            } catch (RuntimeException e) {
                log.error("starter workflow '{}' could not be seeded: {}",
                        starter.slug(), e.getMessage());
            }
        }
        if (seeded > 0) {
            log.info("starter workflows seeded: {}", seeded);
        }
        return seeded;
    }

    private static boolean needsInputsUpgrade(Starter starter,
                                              List<WorkflowDefinition> revisions) {
        if (!"sdd-homelab-uat".equals(starter.slug())) {
            return false;
        }
        return revisions.stream()
                .filter(definition ->
                        definition.getStatus() == WorkflowDefinition.Status.ACTIVE)
                .findFirst()
                .map(definition -> {
                    String inputsSchema = definition.getInputsSchemaJson();
                    return inputsSchema == null || inputsSchema.isBlank()
                            || "[]".equals(inputsSchema.trim());
                })
                .orElse(false);
    }
}
