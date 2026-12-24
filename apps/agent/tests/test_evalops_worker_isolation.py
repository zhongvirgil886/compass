"""Check queue isolation without starting an app, worker, or database."""

from compass_agent.settings import Settings, get_settings


def test_pytest_disables_implicit_evalops_consumers():
    assert get_settings().compass_evalops_worker_enabled is False
    assert Settings().compass_evalops_worker_enabled is False


def test_an_explicit_worker_setting_stays_local_to_its_instance():
    assert Settings(compass_evalops_worker_enabled=True).compass_evalops_worker_enabled is True
    assert get_settings().compass_evalops_worker_enabled is False
