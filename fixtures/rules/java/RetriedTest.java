package fixture;

import io.github.artsok.RepeatedIfExceptionsTest;
import org.junitpioneer.jupiter.RetryingTest;

class RetriedTest {
  @RetryingTest(3)
  void retriedByPioneer() {}

  @RepeatedIfExceptionsTest(repeats = 3)
  void retriedByRerunner() {}
}
