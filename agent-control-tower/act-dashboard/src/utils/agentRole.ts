/**
 * A human role label for an agent. An explicit role always wins; the legacy
 * `ADK` agent type is a runtime epoch, not a role, so it is replaced by the
 * caller's neutral fallback instead of surfacing as jargon.
 */
export function displayAgentRole(
  agent: { role?: string | null; agentType?: string | null },
  fallback: string,
): string {
  const role = agent.role?.trim();
  if (role) return role;
  const type = agent.agentType?.trim();
  if (type && type.toUpperCase() !== 'ADK') return type;
  return fallback;
}
