<?php

declare(strict_types=1);

namespace App\Controller;

use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;
use Twig\Environment;

final class PageController
{
    #[Route('/', methods: ['GET'])]
    public function __invoke(Environment $twig): Response
    {
        return new Response($twig->render('index.html.twig', ['title' => 'Aletha reference app']));
    }
}
