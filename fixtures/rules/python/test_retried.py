import pytest
from flaky import flaky


@flaky(max_runs=3)
def test_flaky_package():
    assert True


@pytest.mark.flaky(reruns=3)
def test_rerunfailures():
    assert True
