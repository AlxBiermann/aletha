package fixture;

import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.Test;

class SkippedTest {
  @Disabled
  @Test
  void later() {}

  @Disabled("flaky on CI")
  @Test
  void flakyOnCi() {}

  @org.junit.Ignore
  @org.junit.Test
  public void junit4Later() {}
}
