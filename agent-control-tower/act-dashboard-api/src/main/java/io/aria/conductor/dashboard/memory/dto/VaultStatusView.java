package io.aria.conductor.dashboard.memory.dto;

import java.util.List;

/** The verified vault read paths and their observed state (QA M2). */
public record VaultStatusView(List<VaultSourceStatusView> sources) {
}
