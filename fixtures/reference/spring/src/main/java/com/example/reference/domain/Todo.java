package com.example.reference.domain;

public record Todo(String text) {
  public static final String EMPTY = "Enter a todo first";

  public Todo {
    text = text.strip();
    if (text.isEmpty()) {
      throw new IllegalArgumentException(EMPTY);
    }
  }
}
