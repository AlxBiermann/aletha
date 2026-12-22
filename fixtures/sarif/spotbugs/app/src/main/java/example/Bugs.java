package example;

public class Bugs {
  private final int[] values = {1};

  public int[] exposed() {
    return values;
  }

  boolean same(String left, String right) {
    return left == right;
  }

  void ignored(String text) {
    text.trim();
  }
}
