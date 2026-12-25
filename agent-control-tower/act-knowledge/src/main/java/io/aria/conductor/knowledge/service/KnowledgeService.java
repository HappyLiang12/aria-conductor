package io.aria.conductor.knowledge.service;

import io.aria.conductor.common.context.ContextSection;
import io.aria.conductor.common.event.KnowledgeApprovedEvent;
import io.aria.conductor.common.event.KnowledgeRetiredEvent;
import io.aria.conductor.common.event.KnowledgeSubmittedEvent;
import io.aria.conductor.common.exception.InvalidStateTransitionException;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.*;
import io.aria.conductor.knowledge.dto.*;
import io.aria.conductor.knowledge.repository.KnowledgeItemRepository;
import io.aria.conductor.knowledge.repository.KnowledgeVersionRepository;
import java.util.ArrayList;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Service
public class KnowledgeService {

    private static final Logger log = LoggerFactory.getLogger(KnowledgeService.class);
    private static final String INITIAL_VERSION = "v0.1.0";

    private final KnowledgeItemRepository itemRepository;
    private final KnowledgeVersionRepository versionRepository;
    private final KnowledgeFileService fileService;
    private final ApplicationEventPublisher eventPublisher;

    public KnowledgeService(KnowledgeItemRepository itemRepository,
                            KnowledgeVersionRepository versionRepository,
                            KnowledgeFileService fileService,
                            ApplicationEventPublisher eventPublisher) {
        this.itemRepository = itemRepository;
        this.versionRepository = versionRepository;
        this.fileService = fileService;
        this.eventPublisher = eventPublisher;
    }

    @Transactional
    public KnowledgeItemResponse submitKnowledge(CreateKnowledgeRequest request) {
        return submitKnowledge(request, null);
    }

    /**
     * Submit knowledge with optional YAML content (used for WORKFLOW type items).
     */
    @Transactional
    public KnowledgeItemResponse submitKnowledge(CreateKnowledgeRequest request, String yamlContent) {
        MDC.put("operation", "knowledge.submit");
        long start = System.currentTimeMillis();
        try {
            log.info("Submitting new knowledge item: name={}, type={}", request.getName(), request.getType());

            KnowledgeItem item = KnowledgeItem.builder()
                    .id(UUID.randomUUID())
                    .name(request.getName())
                    .type(request.getType())
                    .description(request.getDescription())
                    .status(KnowledgeStatus.PENDING)
                    .sensitivity(request.getSensitivity() != null ? request.getSensitivity() : Sensitivity.INTERNAL)
                    .currentVersion(INITIAL_VERSION)
                    .createdAt(Instant.now())
                    .build();

            MDC.put("entityId", item.getId().toString());

            String filePath = fileService.storeContent(item.getType(), item.getName(), INITIAL_VERSION, request.getContent());
            item.setFilePath(filePath);
            item = itemRepository.save(item);

            KnowledgeVersion version = KnowledgeVersion.builder()
                    .id(UUID.randomUUID())
                    .knowledgeItemId(item.getId())
                    .version(INITIAL_VERSION)
                    .status(VersionStatus.PENDING)
                    .content(request.getContent())
                    .yamlContent(yamlContent)
                    .createdAt(Instant.now())
                    .build();
            version = versionRepository.save(version);

            eventPublisher.publishEvent(new KnowledgeSubmittedEvent(
                    this, item.getId(), item.getType().name(), item.getName()));

            log.info("Knowledge item submitted successfully, duration={}ms", System.currentTimeMillis() - start);
            return toResponse(item, version);
        } finally {
            MDC.remove("operation");
            MDC.remove("entityId");
        }
    }

    /**
     * Returns the YAML content for a knowledge item's current (or specified) version.
     * Legacy WORKFLOW items (created before {@code yaml_content} existed) stored the
     * YAML as the version {@code content}; for those the content is served as YAML so
     * the duplicate flow (GET /yaml) keeps producing usable templates.
     */
    @Transactional(readOnly = true)
    public String getYamlContent(UUID knowledgeItemId, String version) {
        KnowledgeItem item = itemRepository.findById(knowledgeItemId)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", knowledgeItemId));

        String targetVersion = version != null ? version : item.getCurrentVersion();

        KnowledgeVersion kv = versionRepository
                .findByKnowledgeItemIdAndVersion(item.getId(), targetVersion)
                .orElse(null);
        if (kv == null) {
            return null;
        }
        String yaml = kv.getYamlContent();
        if ((yaml == null || yaml.isBlank()) && item.getType() == KnowledgeType.WORKFLOW) {
            yaml = kv.getContent();
        }
        return yaml;
    }

    @Transactional(readOnly = true)
    public List<KnowledgeItemResponse> listKnowledge(KnowledgeType type, KnowledgeStatus status) {
        return listKnowledge(type, status, null);
    }

    @Transactional(readOnly = true)
    public List<KnowledgeItemResponse> listKnowledge(KnowledgeType type, KnowledgeStatus status,
                                                     Sensitivity sensitivity) {
        List<KnowledgeItem> items;
        if (type != null && status != null) {
            items = itemRepository.findByTypeAndStatus(type, status);
        } else if (type != null) {
            items = itemRepository.findByType(type);
        } else if (status != null) {
            items = itemRepository.findByStatus(status);
        } else {
            items = itemRepository.findAll();
        }
        return items.stream()
                .filter(item -> sensitivity == null || sensitivity == item.getSensitivity())
                .map(this::toResponseWithLatestVersion)
                .toList();
    }

    @Transactional(readOnly = true)
    public KnowledgeItemResponse getKnowledge(UUID id) {
        KnowledgeItem item = itemRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", id));
        return toResponseWithLatestVersion(item);
    }

    @Transactional
    public KnowledgeItemResponse updateKnowledge(UUID id, UpdateKnowledgeRequest request) {
        KnowledgeItem item = itemRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", id));

        log.info("Updating knowledge item: id={}, currentVersion={}", id, item.getCurrentVersion());

        if (request.getDescription() != null) {
            item.setDescription(request.getDescription());
        }
        if (request.getSensitivity() != null) {
            item.setSensitivity(request.getSensitivity());
        }

        String newVersion = incrementMinorVersion(item.getCurrentVersion());
        String content = request.getContent();
        if (content != null) {
            fileService.storeContent(item.getType(), item.getName(), newVersion, content);
        }

        String yamlContent = request.getYamlContent();
        if (yamlContent == null) {
            KnowledgeVersion current = versionRepository
                    .findByKnowledgeItemIdAndVersion(item.getId(), item.getCurrentVersion())
                    .orElse(null);
            if (current != null) {
                yamlContent = current.getYamlContent();
            }
            // Legacy WORKFLOW items have no stored yamlContent — their YAML lives in
            // `content`. Derive it so the new version does not silently lose the
            // template (which later fails instantiation with
            // "Template has no YAML content").
            if ((yamlContent == null || yamlContent.isBlank())
                    && item.getType() == KnowledgeType.WORKFLOW) {
                String contentSource = (content != null && !content.isBlank())
                        ? content
                        : (current != null ? current.getContent() : null);
                if (contentSource != null && !contentSource.isBlank()) {
                    yamlContent = contentSource;
                }
            }
        }

        KnowledgeVersion version = KnowledgeVersion.builder()
                .id(UUID.randomUUID())
                .knowledgeItemId(item.getId())
                .version(newVersion)
                .status(VersionStatus.PENDING)
                .content(content)
                .yamlContent(yamlContent)
                .createdAt(Instant.now())
                .build();
        version = versionRepository.save(version);

        item.setCurrentVersion(newVersion);
        item.setStatus(KnowledgeStatus.PENDING);
        item = itemRepository.save(item);

        log.info("Knowledge item updated: id={}, newVersion={}", id, newVersion);
        return toResponse(item, version);
    }

    @Transactional
    public KnowledgeItemResponse reviewKnowledge(UUID id, ReviewDecisionRequest request) {
        MDC.put("operation", "knowledge.review");
        MDC.put("entityId", id.toString());
        long start = System.currentTimeMillis();
        try {
            // Pessimistic-lock the row so concurrent opposing reviews serialize: the
            // second reviewer blocks here until the first commits, then sees the decided
            // status below and is rejected by the guard (no @Version on KnowledgeItem).
            KnowledgeItem item = itemRepository.findByIdForUpdate(id)
                    .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", id));

            if (item.getStatus() != KnowledgeStatus.PENDING) {
                throw new InvalidStateTransitionException("KnowledgeItem",
                        item.getStatus().name(),
                        request.getDecision().name());
            }

            final UUID itemId = item.getId();
            final String currentVersion = item.getCurrentVersion();
            KnowledgeVersion latestVersion = versionRepository
                    .findByKnowledgeItemIdAndVersion(itemId, currentVersion)
                    .orElseThrow(() -> new ResourceNotFoundException("KnowledgeVersion",
                            itemId + "/" + currentVersion));

            if (request.getDecision() == ReviewDecisionRequest.ReviewDecision.APPROVED) {
                item.setStatus(KnowledgeStatus.APPROVED);
                latestVersion.setStatus(VersionStatus.APPROVED);
                latestVersion.setApprovedAt(Instant.now());
                log.info("Knowledge item approved successfully, duration={}ms", System.currentTimeMillis() - start);
            } else {
                item.setStatus(KnowledgeStatus.REJECTED);
                latestVersion.setStatus(VersionStatus.REJECTED);
                log.info("Knowledge item rejected, reason={}, duration={}ms",
                        request.getReason(), System.currentTimeMillis() - start);
            }

            item = itemRepository.save(item);
            latestVersion = versionRepository.save(latestVersion);

            if (item.getStatus() == KnowledgeStatus.APPROVED) {
                eventPublisher.publishEvent(new KnowledgeApprovedEvent(
                        this, item.getId(), item.getName(), item.getType().name()));
            }

            return toResponse(item, latestVersion);
        } finally {
            MDC.remove("operation");
            MDC.remove("entityId");
        }
    }

    @Transactional
    public KnowledgeItemResponse retireKnowledge(UUID id) {
        MDC.put("operation", "knowledge.retire");
        MDC.put("entityId", id.toString());
        long start = System.currentTimeMillis();
        try {
            KnowledgeItem item = itemRepository.findById(id)
                    .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", id));

            if (item.getStatus() != KnowledgeStatus.APPROVED
                    && item.getStatus() != KnowledgeStatus.PENDING) {
                throw new InvalidStateTransitionException("KnowledgeItem",
                        item.getStatus().name(), "RETIRED");
            }

            item.setStatus(KnowledgeStatus.RETIRED);
            item.setRetiredAt(Instant.now());
            item = itemRepository.save(item);

            eventPublisher.publishEvent(new KnowledgeRetiredEvent(
                    this, item.getId(), item.getName()));

            log.info("Knowledge item retired successfully, duration={}ms", System.currentTimeMillis() - start);
            return toResponseWithLatestVersion(item);
        } finally {
            MDC.remove("operation");
            MDC.remove("entityId");
        }
    }

    @Transactional(readOnly = true)
    public List<KnowledgeVersionResponse> getVersions(UUID itemId) {
        itemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", itemId));

        return versionRepository.findByKnowledgeItemIdOrderByCreatedAtDesc(itemId)
                .stream()
                .map(this::toVersionResponse)
                .toList();
    }

    @Transactional(readOnly = true)
    public KnowledgeVersionResponse getVersionContent(UUID itemId, String version) {
        KnowledgeItem item = itemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", itemId));

        KnowledgeVersion kv = versionRepository.findByKnowledgeItemIdAndVersion(itemId, version)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeVersion", itemId + "/" + version));

        // Try filesystem first, fall back to DB content
        String content = fileService.readContent(item.getType(), item.getName(), version)
                .orElse(kv.getContent());

        return KnowledgeVersionResponse.builder()
                .id(kv.getId())
                .version(kv.getVersion())
                .status(kv.getStatus())
                .content(content)
                .yamlContent(kv.getYamlContent())
                .createdAt(kv.getCreatedAt())
                .approvedAt(kv.getApprovedAt())
                .build();
    }

    @Transactional
    public KnowledgeItemResponse promoteKnowledgeItem(UUID sourceItemId, PromoteKnowledgeRequest request) {
        KnowledgeItem source = itemRepository.findById(sourceItemId)
                .orElseThrow(() -> new ResourceNotFoundException("KnowledgeItem", sourceItemId));

        String name = request.getTargetName() != null ? request.getTargetName() : source.getName();
        String version = "v1.0.0"; // Major version bump on promotion

        // Get content from the current version of the source item
        String content = versionRepository.findByKnowledgeItemIdAndVersion(sourceItemId, source.getCurrentVersion())
                .map(KnowledgeVersion::getContent)
                .orElse("");

        KnowledgeItem promoted = KnowledgeItem.builder()
                .id(UUID.randomUUID())
                .name(name)
                .type(request.getTargetType())
                .description("Promoted from " + source.getType() + ": " + source.getName())
                .status(KnowledgeStatus.PENDING)
                .sensitivity(source.getSensitivity())
                .currentVersion(version)
                .createdAt(Instant.now())
                .build();

        String filePath = fileService.storeContent(promoted.getType(), promoted.getName(), version, content);
        promoted.setFilePath(filePath);
        promoted = itemRepository.save(promoted);

        KnowledgeVersion kv = KnowledgeVersion.builder()
                .id(UUID.randomUUID())
                .knowledgeItemId(promoted.getId())
                .version(version)
                .status(VersionStatus.PENDING)
                .content(content)
                .createdAt(Instant.now())
                .build();
        kv = versionRepository.save(kv);

        log.info("Promoted knowledge item {} ({}) to new item {} ({})",
                sourceItemId, source.getType(), promoted.getId(), request.getTargetType());

        return toResponse(promoted, kv);
    }

    /**
     * Returns up to {@code limit} APPROVED knowledge items ordered by most recently updated.
     * Used by AriaService to inject knowledge context into the system prompt.
     */
    @Transactional(readOnly = true)
    public List<KnowledgeItem> getApprovedKnowledgeContext(int limit) {
        List<KnowledgeItem> all = itemRepository.findByStatusOrderByUpdatedAtDesc(KnowledgeStatus.APPROVED);
        return all.size() <= limit ? all : all.subList(0, limit);
    }

    /**
     * Typed knowledge sections for the context envelope (P3/P4/P6): one bounded
     * query for the newest approved items and one section per item, filtered by the
     * provider's sensitivity ceiling. The filter fails closed: an item with no
     * recorded sensitivity is treated as {@link Sensitivity#INTERNAL}, and a null
     * ceiling means {@code INTERNAL}.
     */
    @Transactional(readOnly = true)
    public List<ContextSection> buildKnowledgeSections(int limit, Sensitivity ceiling) {
        Sensitivity maxSensitivity = ceiling == null ? Sensitivity.INTERNAL : ceiling;
        List<KnowledgeItem> approved = itemRepository
                .findByStatusOrderByUpdatedAtDesc(KnowledgeStatus.APPROVED, PageRequest.of(0, limit));
        List<ContextSection> sections = new ArrayList<>();
        for (KnowledgeItem item : approved) {
            Sensitivity itemSensitivity = item.getSensitivity() == null
                    ? Sensitivity.INTERNAL
                    : item.getSensitivity();
            if (itemSensitivity.ordinal() > maxSensitivity.ordinal()) {
                continue;
            }
            String body = currentVersionBody(item);
            String content = body == null || body.isBlank()
                    ? clippedDescription(item)
                    : combinedBody(item.getDescription(), body);
            sections.add(new ContextSection(
                    "knowledge:" + item.getId(),
                    item.getName(),
                    content,
                    itemSensitivity,
                    List.of(item.getId().toString()),
                    false,
                    null));
        }
        return sections;
    }

    /**
     * Reads the approved item's current version body, preferring the stored file and falling
     * back to the version row's content. A missing version or unreadable file yields null so
     * the caller can fall back to the item description.
     */
    private String currentVersionBody(KnowledgeItem item) {
        String version = item.getCurrentVersion();
        KnowledgeVersion kv = versionRepository
                .findByKnowledgeItemIdAndVersion(item.getId(), version)
                .orElse(null);
        String fileContent = null;
        try {
            java.util.Optional<String> stored = fileService.readContent(
                    item.getType(), item.getName(), version);
            fileContent = stored != null ? stored.orElse(null) : null;
        } catch (RuntimeException e) {
            log.warn("Could not read stored content for knowledge item {}@{}: {}",
                    item.getId(), version, e.getMessage());
        }
        if (fileContent != null && !fileContent.isBlank()) {
            return fileContent;
        }
        return kv != null ? kv.getContent() : null;
    }

    private static String combinedBody(String description, String body) {
        String combined = body;
        if (description != null && !description.isBlank() && !body.contains(description)) {
            combined = description + "\n\n" + body;
        }
        if (combined.length() > 1500) {
            combined = combined.substring(0, 1500) + "... [truncated]";
        }
        return combined;
    }

    /**
     * The description carried into a knowledge section, clipped to at most 500 characters
     * (ellipsis included) so one verbose item cannot flood the envelope.
     */
    private static String clippedDescription(KnowledgeItem item) {
        String content = item.getDescription() != null ? item.getDescription() : "";
        if (content.length() > 500) {
            content = content.substring(0, 497) + "...";
        }
        return content;
    }

    @Transactional(readOnly = true)
    public KnowledgeStatsResponse getStats() {
        List<KnowledgeItem> all = itemRepository.findAll();
        long total = all.size();

        var countByType = all.stream()
                .collect(Collectors.groupingBy(
                        i -> i.getType().name(), Collectors.counting()));

        var countByStatus = all.stream()
                .collect(Collectors.groupingBy(
                        i -> i.getStatus().name(), Collectors.counting()));

        return KnowledgeStatsResponse.builder()
                .totalItems(total)
                .countByType(countByType)
                .countByStatus(countByStatus)
                .build();
    }

    private String incrementMinorVersion(String currentVersion) {
        // v0.1.0 -> v0.2.0
        String stripped = currentVersion.startsWith("v") ? currentVersion.substring(1) : currentVersion;
        String[] parts = stripped.split("\\.");
        int major = Integer.parseInt(parts[0]);
        int minor = Integer.parseInt(parts[1]);
        int patch = Integer.parseInt(parts[2]);
        return String.format("v%d.%d.%d", major, minor + 1, patch);
    }

    KnowledgeItemResponse toResponseWithLatestVersion(KnowledgeItem item) {
        List<KnowledgeVersion> versions = versionRepository
                .findByKnowledgeItemIdOrderByCreatedAtDesc(item.getId());
        KnowledgeVersion latest = versions.isEmpty() ? null : versions.get(0);
        return toResponse(item, latest);
    }

    private KnowledgeItemResponse toResponse(KnowledgeItem item, KnowledgeVersion version) {
        return KnowledgeItemResponse.builder()
                .id(item.getId())
                .name(item.getName())
                .type(item.getType())
                .description(item.getDescription())
                .currentVersion(item.getCurrentVersion())
                .status(item.getStatus())
                .sensitivity(item.getSensitivity())
                .filePath(item.getFilePath())
                .createdAt(item.getCreatedAt())
                .updatedAt(item.getUpdatedAt())
                .retiredAt(item.getRetiredAt())
                .latestVersion(version != null ? toVersionResponse(version) : null)
                .build();
    }

    private KnowledgeVersionResponse toVersionResponse(KnowledgeVersion version) {
        return KnowledgeVersionResponse.builder()
                .id(version.getId())
                .version(version.getVersion())
                .status(version.getStatus())
                .content(version.getContent())
                .yamlContent(version.getYamlContent())
                .createdAt(version.getCreatedAt())
                .approvedAt(version.getApprovedAt())
                .build();
    }
}
