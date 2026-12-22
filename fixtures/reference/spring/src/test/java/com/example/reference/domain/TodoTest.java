package com.example.reference.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import org.junit.jupiter.api.Test;

class TodoTest {
  @Test
  void stripsTheText() {
    assertThat(new Todo("  Buy milk ").text()).isEqualTo("Buy milk");
  }

  @Test
  void refusesAnEmptyText() {
    assertThatIllegalArgumentException().isThrownBy(() -> new Todo("  ")).withMessage(Todo.EMPTY);
  }
}
