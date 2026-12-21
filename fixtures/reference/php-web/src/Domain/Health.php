<?php

declare(strict_types=1);

namespace App\Domain;

final readonly class Health
{
    private function __construct(public bool $ok)
    {
    }

    public static function current(): self
    {
        return new self(ok: true);
    }
}
