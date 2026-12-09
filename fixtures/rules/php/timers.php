<?php

namespace App;

use function usleep as pause;

function wait_a_bit(): void
{
    sleep(1);
    \usleep(500);
    pause(500);
    time_nanosleep(0, 500);
    time_sleep_until(microtime(true) + 1);
}
