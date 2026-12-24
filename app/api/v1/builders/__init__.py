"""Build API responses from service results.

Endpoints touched by sharing return these instead of table instances, so
computed fields (the caller's role, permissions, attribution) are added in
one place.
"""
