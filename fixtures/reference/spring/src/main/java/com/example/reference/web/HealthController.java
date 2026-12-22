package com.example.reference.web;

import com.example.reference.domain.Health;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {
  @GetMapping("/api/health")
  public Health health() {
    return Health.current();
  }
}
