#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Every form the rules allow: a docstring is a string, not a comment."""
import asyncio
import sys
import unittest

import pytest

numpy = pytest.importorskip("numpy")


async def yield_to_the_loop():
    await asyncio.sleep(0)


@pytest.mark.skipif(sys.platform == "win32", reason="posix only")
def test_posix_only():
    assert True


@unittest.skipUnless(sys.platform == "linux", "linux only")
def test_linux_only():
    assert True


def test_needs_feature():
    if not hasattr(sys, "getrefcount"):
        pytest.skip("needs getrefcount")
    assert True


@pytest.mark.xfail(strict=True)
def test_known_bug():
    assert False
