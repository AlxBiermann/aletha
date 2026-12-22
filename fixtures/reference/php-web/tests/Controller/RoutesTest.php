<?php

declare(strict_types=1);

namespace App\Tests\Controller;

use App\Kernel;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;

final class RoutesTest extends TestCase
{
    private string $cache = '';

    #[\Override]
    protected function setUp(): void
    {
        $this->cache = sys_get_temp_dir().'/reference-app-'.bin2hex(random_bytes(8));
        $_SERVER['APP_CACHE_DIR'] = $this->cache;
    }

    #[\Override]
    protected function tearDown(): void
    {
        unset($_SERVER['APP_CACHE_DIR']);
        new Filesystem()->remove($this->cache);
    }

    public function testServesThePage(): void
    {
        $response = $this->get('/');

        self::assertSame(200, $response->getStatusCode());
        self::assertStringContainsString('<title>Aletha reference app</title>', (string) $response->getContent());
    }

    public function testServesHealthAsJson(): void
    {
        $response = $this->get('/api/health');

        self::assertSame(200, $response->getStatusCode());
        self::assertSame('application/json', $response->headers->get('Content-Type'));
        self::assertSame('{"ok":true}', $response->getContent());
    }

    public function testServesNothingElse(): void
    {
        self::assertSame(404, $this->get('/missing')->getStatusCode());
    }

    private function get(string $path): Response
    {
        $kernel = new Kernel('test', false);
        try {
            return $kernel->handle(Request::create($path));
        } finally {
            $kernel->shutdown();
            restore_exception_handler();
        }
    }
}
