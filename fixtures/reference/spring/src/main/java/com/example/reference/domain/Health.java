package com.example.reference.domain;

public record Health(boolean ok) {
  public static Health current() {
    return new Health(true);
  }
}
