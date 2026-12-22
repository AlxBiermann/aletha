<?php

declare(strict_types=1);

namespace App\Domain;

final readonly class Todo
{
    private function __construct(public string $text)
    {
    }

    public static function fromInput(string $input): self
    {
        $text = trim($input);
        if ('' === $text) {
            throw new EmptyTodo();
        }

        return new self($text);
    }
}
