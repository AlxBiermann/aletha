<?php

use PHPUnit\Framework\TestCase;

// The repository's own code: only the root's vendor/ holds Composer's packages.
sleep(1);

final class OwnTest extends TestCase
{
    public function test_skipped(): void
    {
        $this->markTestSkipped('later');
    }
}
