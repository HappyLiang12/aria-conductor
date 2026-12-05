import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  ApprovalPolicyLabel,
  policyApprovalMode,
} from '../approval/ApprovalPolicyLabel';

describe('policyApprovalMode', () => {
  it('reads the mode from the dashboard policy marker only', () => {
    expect(
      policyApprovalMode(
        'auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash',
      ),
    ).toBe('FULL');
    expect(
      policyApprovalMode(
        'auto-approved by approvalMode=AUTO (policy=dashboard.approval-mode) tool=read_file',
      ),
    ).toBe('AUTO');
  });

  it('does not invent a mode from an arbitrary reason', () => {
    expect(policyApprovalMode('looks safe')).toBeNull();
    expect(policyApprovalMode('')).toBeNull();
    expect(policyApprovalMode(null)).toBeNull();
    expect(policyApprovalMode(undefined)).toBeNull();
  });

  it('does not read the live socket marker as a dashboard policy decision', () => {
    // The glasses/live surface writes its own marker (lowercase mode, different
    // policy); it must never be labelled as a dashboard run-mode settle.
    expect(
      policyApprovalMode('auto-approved by live approvalMode=full (policy=live.approval-mode)'),
    ).toBeNull();
  });
});

describe('ApprovalPolicyLabel', () => {
  it('labels a policy-settled ask as auto-approved by its mode', () => {
    render(
      <ApprovalPolicyLabel reason="auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash" />,
    );
    expect(screen.getByText(/auto-approved · full/i)).toBeInTheDocument();
  });

  it('labels an AUTO settle with its mode', () => {
    render(
      <ApprovalPolicyLabel reason="auto-approved by approvalMode=AUTO (policy=dashboard.approval-mode) tool=read_file" />,
    );
    expect(screen.getByText(/auto-approved · auto/i)).toBeInTheDocument();
  });

  it('leaves an operator decision unlabeled', () => {
    render(<ApprovalPolicyLabel reason="looks safe" />);
    expect(screen.queryByText(/auto-approved/i)).not.toBeInTheDocument();
  });

  it('renders nothing when the reason is absent', () => {
    const { container } = render(<ApprovalPolicyLabel reason={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
