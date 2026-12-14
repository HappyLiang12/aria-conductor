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
                            + "up to three times), and merge only through the operator gate.",
                    WorkflowDefinition.Category.DEV, """
                            slug: sdd-homelab-uat
                            name: SDD Homelab UAT
                            description: Sandbox development, UAT deploy, QA verification, merge gate.
                            category: DEV
                            entry: sandbox_dev
                            nodes:
                              - id: sandbox_dev
                                kind: AGENT
                                title: Develop in the sandbox
                                agent: dev
                                prompt: "Implement the requested change on a feature branch in the sandbox."
                                next: deploy_uat
                              - id: deploy_uat
                                kind: TOOL
                                title: Confirm the target fleet
                                tool: list_agents
                                next: qa_verify
                              - id: qa_verify
                                kind: AGENT
                                title: Verify on UAT
                                agent: qa
                                prompt: "Run the UAT verification and answer with verdict PASS or FAIL."
                                routes:
                                  - when: output.verdict == 'FAIL'
                                    goto: sandbox_dev
                                    max_attempts: 3
                                    on_exhausted: END
                                  - when: true
                                    goto: merge_gate
                              - id: merge_gate
                                kind: GATE
                                title: Merge gate
                                prompt: "QA verdict is in. Approve the merge or reject the change."
                                gate:
                                  mode: APPROVE_REJECT
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: END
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
            if (!definitions.findBySlugOrderByVersionDesc(starter.slug()).isEmpty()) {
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
}
