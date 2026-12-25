package io.aria.conductor.app.starter;

import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * Seeds three heterogeneous starter workflows on first boot: a personal-assistant
 * brief, a homelab SDD/UAT loop, and a 3D-print factory loop. Each is a validated
 * declarative YAML document published ACTIVE; the seed is idempotent per slug and
 * a failure seeds nothing rather than aborting application startup.
 *
 * <p>Disabled by default so a fresh install boots with zero personal starter
 * templates; Go-Live can opt in with {@code ARIA_WORKFLOWS_SEED_STARTERS=true}.
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "aria.workflows.seed-starters", havingValue = "true", matchIfMissing = false)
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
                    "Clone the repository, implement the task on a feature branch, open a Draft PR, "
                            + "let QA verify (retrying development up to twice), report, and hold "
                            + "merge/escalation gates in the Decision Queue.",
                    WorkflowDefinition.Category.DEV, """
                            slug: sdd-homelab-uat
                            name: SDD Homelab UAT
                            description: Draft PR delivery from the sandbox, QA verification, report, merge and escalation gates.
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
                              - name: uat_url
                                type: STRING
                                required: false
                                default: "http://aria-frontend:3000"
                                description: "Frontend URL used for UI screenshots and verification"
                            nodes:
                              - id: sandbox_dev
                                kind: AGENT
                                title: Develop in the sandbox
                                agent: dev
                                prompt: |
                                  Work on repository {{inputs.repo_url}} (base branch {{inputs.branch}}).
                                  1. Clone {{inputs.repo_url}} (base branch {{inputs.branch}}) and create a new feature branch for this task.
                                  2. Implement the requested change: {{inputs.task}}. For UI screenshots against {{inputs.uat_url}}, require('playwright') is already available with preinstalled Chromium via NODE_PATH for instant screenshots; do NOT reinstall Playwright or Chromium.
                                  3. Commit the change, push using the injected GH_TOKEN/GITHUB_TOKEN environment variable, and open a Draft PR with: gh pr create --draft --base {{inputs.branch}}.
                                  4. Upload updated screenshots, patches, reports and evidence files by running aria-upload <file> in the shell (ARIA_API_URL, ARIA_WORKFLOW_RUN_ID and ARIA_NODE_RUN_ID are already set in your environment; aria-upload prints JSON with artifactId and downloadUrl).
                                  5. Address any QA feedback from the previous attempt: {{nodes.qa_verify.output.feedback}}
                                  6. You MUST output the final JSON object as your last text message: {"status":"READY"|"BLOCKED","branch":"...","prUrl":"...","commitSha":"...","summary":"...","blocker":"..."}. Set "status":"BLOCKED" (with blocker details) when clone, push, PR creation, or required environment setup fails.
                                routes:
                                  - when: output.status == 'READY'
                                    goto: qa_verify
                                  - when: true
                                    goto: escalate_gate
                              - id: qa_verify
                                kind: AGENT
                                title: Verify the Draft PR
                                agent: qa
                                prompt: |
                                  Independently verify the Draft PR {{nodes.sandbox_dev.output.prUrl}} on branch {{nodes.sandbox_dev.output.branch}} on GitHub.
                                  Use gh pr view and gh pr diff to inspect the actual changes and confirm the requested task is genuinely delivered: {{inputs.task}}.
                                  Upload any QA verification screenshots, logs or evidence files by running aria-upload <file> in the shell (ARIA_API_URL, ARIA_WORKFLOW_RUN_ID and ARIA_NODE_RUN_ID are already set in your environment).
                                  Return strict JSON only: {"verdict":"PASS"|"FAIL","feedback":"..."}.
                                routes:
                                  - when: output.verdict == 'PASS'
                                    goto: qa_report
                                  - when: true
                                    goto: sandbox_dev
                                    max_attempts: 2
                                    on_exhausted: escalate_gate
                              - id: qa_report
                                kind: REPORT
                                title: QA summary
                                report: sdd-qa-summary
                                prompt: |
                                  <h1>SDD QA summary</h1>
                                  <p><strong>Task:</strong> {{inputs.task}}</p>
                                  <p><strong>Draft PR:</strong> {{nodes.sandbox_dev.output.prUrl}}</p>
                                  <p><strong>Branch:</strong> {{nodes.sandbox_dev.output.branch}}</p>
                                  <p><strong>Commit:</strong> {{nodes.sandbox_dev.output.commitSha}}</p>
                                  <p><strong>DEV summary:</strong> {{nodes.sandbox_dev.output.summary}}</p>
                                  <p><strong>QA verdict:</strong> {{nodes.qa_verify.output.verdict}}</p>
                                  <p><strong>QA feedback:</strong> {{nodes.qa_verify.output.feedback}}</p>
                                next: merge_gate
                              - id: merge_gate
                                kind: GATE
                                title: Merge gate
                                prompt: "Review the Draft PR {{nodes.sandbox_dev.output.prUrl}} for {{inputs.task}}. QA report: {{nodes.qa_report.output.name}}. Uploaded screenshot artifacts are available in the Decision Queue. Approve to accept the change or reject it."
                                gate:
                                  mode: APPROVE_REJECT
                                  title: "Merge Draft PR: {{inputs.task}}"
                                  risk_tier: PUSH
                                  summary_markdown: |
                                    **Draft PR:** [{{nodes.sandbox_dev.output.branch}}]({{nodes.sandbox_dev.output.prUrl}})

                                    {{nodes.sandbox_dev.output.summary}}

                                    **QA verdict:** {{nodes.qa_verify.output.verdict}}

                                    **QA feedback:** {{nodes.qa_verify.output.feedback}}
                                  links:
                                    - label: Draft PR
                                      url: "{{nodes.sandbox_dev.output.prUrl}}"
                                    - label: QA report
                                      url: "/api/v1/artifacts/{{nodes.qa_report.output.artifactId}}/content"
                                  metrics:
                                    - label: Branch
                                      value: "{{nodes.sandbox_dev.output.branch}}"
                                    - label: Commit
                                      value: "{{nodes.sandbox_dev.output.commitSha}}"
                                    - label: QA verdict
                                      value: "{{nodes.qa_verify.output.verdict}}"
                                  approve_label: "Approve & merge"
                                  reject_label: "Request changes"
                                  approve_effect: "Marks the workflow COMPLETED and keeps the Draft PR ready for manual merge."
                                  reject_effect: "Re-dispatches sandbox_dev for another revision attempt."
                                routes:
                                  - when: decision == 'APPROVED'
                                    goto: END
                                  - when: decision == 'REJECTED'
                                    goto: sandbox_dev
                                    max_attempts: 3
                                    on_exhausted: END
                              - id: escalate_gate
                                kind: GATE
                                title: "Blocked or QA retries exhausted — operator decision"
                                prompt: "Development is blocked or QA retries are exhausted for {{inputs.task}}. Open the run to review the DEV status and blocker, the Draft PR (if any), and the latest QA feedback. Approve to accept this outcome and close the run; reject to record a rejection. Either decision ends the run."
                                gate:
                                  mode: APPROVE_REJECT
                                  title: "Blocked or QA retries exhausted"
                                  risk_tier: HIGH
                                  summary_markdown: |
                                    Development is blocked or QA retries are exhausted for **{{inputs.task}}**.

                                    Open the run to review the DEV status and blocker, the Draft PR (if any), and the latest QA feedback. Either decision ends the run.
                                  metrics:
                                    - label: Task
                                      value: "{{inputs.task}}"
                                  approve_label: "Accept outcome"
                                  reject_label: "Reject"
                                  approve_effect: "Accepts this outcome and closes the run."
                                  reject_effect: "Records a rejection and closes the run."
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
                                  title: "Approve model for dispatch"
                                  risk_tier: MEDIUM
                                  summary_markdown: |
                                    The geometry audit finished with verdict **{{nodes.vlm_geometry_audit.output.verdict}}**.

                                    Preview the audited model before dispatch. Approve to send it to dispatch, or reject to stop the run.
                                  metrics:
                                    - label: Geometry verdict
                                      value: "{{nodes.vlm_geometry_audit.output.verdict}}"
                                  approve_label: "Approve dispatch"
                                  reject_label: "Reject"
                                  approve_effect: "Sends the model to dispatch and records the summary."
                                  reject_effect: "Stops the workflow; the model is not dispatched."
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

    /** Seeds and publishes every starter whose slug has no current revision yet. */
    public synchronized int seed() {
        int seeded = 0;
        for (Starter starter : STARTERS) {
            List<WorkflowDefinition> revisions =
                    definitions.findBySlugOrderByVersionDesc(starter.slug());
            WorkflowDefinition active = activeRevision(revisions);
            if (!revisions.isEmpty() && !needsUpgrade(starter, active)) {
                continue;
            }
            if (active != null
                    && active.getCreatedBy() == WorkflowDefinition.CreatedBy.USER) {
                // A user-authored active revision is never replaced by starter seeding.
                continue;
            }
            try {
                WorkflowDefinition draft = definitionService.createDraft(starter.slug(),
                        starter.name(), starter.description(), starter.category(),
                        starter.yaml(), WorkflowDefinition.CreatedBy.ARIA);
                if (active != null
                        && active.getCreatedBy() != WorkflowDefinition.CreatedBy.USER) {
                    definitionService.archive(active.getId());
                }
                definitionService.publishStarterTemplate(draft.getId());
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

    private static WorkflowDefinition activeRevision(List<WorkflowDefinition> revisions) {
        if (revisions == null) {
            return null;
        }
        return revisions.stream()
                .filter(definition ->
                        definition.getStatus() == WorkflowDefinition.Status.ACTIVE)
                .findFirst()
                .orElse(null);
    }

    private static boolean needsUpgrade(Starter starter, WorkflowDefinition active) {
        if (!"sdd-homelab-uat".equals(starter.slug()) || active == null) {
            return false;
        }
        return !normalizeYaml(active.getDefinitionYaml()).equals(normalizeYaml(starter.yaml()));
    }

    private static String normalizeYaml(String yaml) {
        return yaml == null ? "" : yaml.replace("\r\n", "\n").trim();
    }
}
