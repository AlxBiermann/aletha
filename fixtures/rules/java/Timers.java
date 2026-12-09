package fixture;

import static java.lang.Thread.sleep;
import static java.util.concurrent.TimeUnit.MILLISECONDS;

import java.util.concurrent.TimeUnit;

public class Timers {
  void waitABit() throws InterruptedException {
    Thread.sleep(100);
    java.lang.Thread.sleep(100);
    TimeUnit.SECONDS.sleep(1);
    MILLISECONDS.sleep(100);
    sleep(100);
  }
}
