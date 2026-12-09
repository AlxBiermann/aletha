import unittest

import pytest

pytestmark = pytest.mark.skip


@pytest.mark.skip(reason="later")
def test_skip_mark():
    assert True


@pytest.mark.skipif(True, reason="off")
def test_skipif_true():
    assert True


@pytest.mark.xfail(reason="flaky on CI")
def test_xfail_not_strict():
    assert True


def test_skip_call():
    pytest.skip("later")


class Suite(unittest.TestCase):
    @unittest.skip("later")
    def test_unittest_skip(self):
        assert True

    @unittest.skipIf(True, "off")
    def test_unittest_skip_if_true(self):
        assert True

    def test_skip_test(self):
        self.skipTest("later")
