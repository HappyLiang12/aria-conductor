package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.RemoteMcpServer;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface RemoteMcpServerRepository extends JpaRepository<RemoteMcpServer, String> {

    Optional<RemoteMcpServer> findByName(String name);

    boolean existsByName(String name);

    List<RemoteMcpServer> findByEnabledTrueOrderByNameAsc();
}
