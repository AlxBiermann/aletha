<?php

// a comment that drifts
$value = 1; # phpcs:ignore

/**
 * Doubles the value.
 *
 * @return int
 */
function double(int $value): int
{
    /** @phpstan-ignore-next-line */
    return $value * 2;
}
