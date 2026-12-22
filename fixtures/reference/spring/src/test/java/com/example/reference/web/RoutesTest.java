package com.example.reference.web;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.assertj.MockMvcTester;

@SpringBootTest
@AutoConfigureMockMvc
class RoutesTest {
  @Autowired private MockMvcTester mvc;

  @Test
  void servesThePage() {
    assertThat(mvc.get().uri("/")).hasStatusOk().hasForwardedUrl("index.html");
    assertThat(mvc.get().uri("/index.html"))
        .hasStatusOk()
        .bodyText()
        .contains("<title>Aletha reference app</title>");
  }

  @Test
  void servesHealthAsJson() {
    assertThat(mvc.get().uri("/api/health"))
        .hasStatusOk()
        .hasContentType(MediaType.APPLICATION_JSON)
        .bodyText()
        .isEqualTo("{\"ok\":true}");
  }

  @ParameterizedTest
  @ValueSource(strings = {"/static/index.html", "/application.properties", "/missing"})
  void servesNothingElse(String path) {
    assertThat(mvc.get().uri(path)).hasStatus(HttpStatus.NOT_FOUND);
  }
}
