<?php

declare(strict_types=1);

function length(string $text): int
{
    return strlen($text);
}

function wrongArgument(): int
{
    return length(42);
}

function missingFunction(): int
{
    return undefinedFunction();
}

/** @psalm-suppress InvalidReturnStatement */
function suppressed(): int
{
    return "text";
}

function info()
{
    return 1;
}

function grown(): int
{
    return length(false);
}
