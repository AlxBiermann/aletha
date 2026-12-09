package fixture;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;

class AllowedTest {
  private final String note = "// a string, not a comment";

  @DisabledOnOs(OS.WINDOWS)
  @Test
  void posixOnly() {}

  @Test
  void linuxOnly() {
    assumeTrue(System.getProperty("os.name").startsWith("Linux"));
  }

  @RepeatedTest(3)
  void everyRepetitionMustPass() {}

  @SuppressWarnings("unchecked")
  @Test
  void waitsOnTheCondition() throws Exception {
    CountDownLatch latch = new CountDownLatch(1);
    latch.await(5, TimeUnit.SECONDS);
    CompletableFuture.completedFuture(note).get(5, TimeUnit.SECONDS);
    await().atMost(Duration.ofSeconds(5)).until(() -> latch.getCount() == 0);
  }
}
