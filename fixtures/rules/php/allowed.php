#!/usr/bin/env php
<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\RequiresOperatingSystemFamily;
use PHPUnit\Framework\Attributes\RequiresPhpExtension;
use PHPUnit\Framework\TestCase;

/**
 * @template T of object
 * @extends \ArrayObject<int, T>
 */
final class Registry extends \ArrayObject
{
    /** @var list<string> */
    private array $names = [];

    /**
     * @param array{id: int, name: string} $row
     * @return list<string>
     */
    public function add(array $row): array
    {
        $this->names[] = $row['name'];
        return $this->names;
    }
}

final class AllowedTest extends TestCase
{
    #[RequiresOperatingSystemFamily('Linux')]
    #[RequiresPhpExtension('intl')]
    public function test_platform_attributes(): void
    {
        self::assertTrue(true);
    }

    public function test_skip_on_a_condition(): void
    {
        if (!extension_loaded('intl')) {
            $this->markTestSkipped('needs intl');
        }
        self::assertTrue(true);
    }

    #[DataProvider('cases')]
    public function test_wait_on_the_stream(int $seconds): void
    {
        $read = [STDIN];
        $none = null;
        stream_select($read, $none, $none, $seconds);
        self::assertSame("# no comment", '# no comment');
    }

    /** @return list<array{int}> */
    public static function cases(): array
    {
        return [[0]];
    }
}
