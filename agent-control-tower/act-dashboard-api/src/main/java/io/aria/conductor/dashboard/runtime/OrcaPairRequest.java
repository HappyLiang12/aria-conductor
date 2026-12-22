package io.aria.conductor.dashboard.runtime;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** Request body of {@code POST /api/v1/runtime/orca/pair}. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrcaPairRequest {

    /** Optional pairing host or host:port; the runtime's configured default is used when absent. */
    private String address;

    /** Whether the runtime should produce a mobile pairing payload. */
    private Boolean mobile;

    /** Record-style accessor kept alongside the bean getter. */
    public String address() {
        return address;
    }

    /** Record-style accessor kept alongside the bean getter. */
    public Boolean mobile() {
        return mobile;
    }
}
