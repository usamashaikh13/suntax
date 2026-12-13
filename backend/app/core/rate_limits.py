"""Shared HTTP route limiter."""
from inspect import signature
from typing import get_type_hints

from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.config import settings

limiter = Limiter(key_func=get_remote_address, enabled=settings.ENVIRONMENT != "test")


def route_limit(limit):
    """Keep FastAPI's route annotations resolvable after SlowAPI wraps the endpoint."""
    def decorate(endpoint):
        wrapped = limiter.limit(limit)(endpoint)
        annotations = get_type_hints(endpoint)
        original = signature(endpoint)
        wrapped.__signature__ = original.replace(
            parameters=[
                parameter.replace(annotation=annotations.get(parameter.name, parameter.annotation))
                for parameter in original.parameters.values()
            ],
            return_annotation=annotations.get("return", original.return_annotation),
        )
        return wrapped

    return decorate
