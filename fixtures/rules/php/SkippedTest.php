<?php

use PHPUnit\Framework\TestCase;

final class SkippedTest extends TestCase
{
    public function test_skipped(): void
    {
        $this->markTestSkipped('later');
    }

    public function test_incomplete(): void
    {
        self::markTestIncomplete('later');
    }

    public function test_skipped_always(): void
    {
        if (true) {
            static::markTestSkipped('later');
        }
    }
}
