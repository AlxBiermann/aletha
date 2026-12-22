<?php

declare(strict_types=1);

namespace App\Tests\Domain;

use App\Domain\EmptyTodo;
use App\Domain\Todo;
use PHPUnit\Framework\TestCase;

final class TodoTest extends TestCase
{
    public function testTrimsTheInput(): void
    {
        self::assertSame('Buy milk', Todo::fromInput("  Buy milk \n")->text);
    }

    public function testRefusesAnEmptyInput(): void
    {
        $this->expectExceptionObject(new EmptyTodo());
        Todo::fromInput(" \t");
    }

    public function testExplainsAnEmptyInputAsThePageDoes(): void
    {
        self::assertSame('Enter a todo first', new EmptyTodo()->getMessage());
    }
}
