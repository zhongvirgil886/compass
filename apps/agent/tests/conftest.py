"""Keep Agent test application lifespans off the shared EvalOps queue."""

import pytest
from compass_agent.settings import get_settings


def pytest_configure(config: pytest.Config) -> None:
    # TestClient starts the app lifespan even when a test overrides only request sessions.
    # Apply before collection so both cached and freshly constructed settings are isolated.
    env = pytest.MonkeyPatch()
    env.setenv("COMPASS_EVALOPS_WORKER_ENABLED", "false")
    get_settings.cache_clear()
    config.add_cleanup(get_settings.cache_clear)
    config.add_cleanup(env.undo)
