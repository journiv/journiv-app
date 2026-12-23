"""
API v1 router.
"""
from fastapi import APIRouter, Depends

from app.api.v1.endpoints import (
    activities,
    activity_groups,
    admin,
    analytics,
    auth,
    entries,
    goals,
    health,
    instance_config,
    journals,
    license,
    location,
    media,
    moments,
    moods,
    oidc,
    people,
    people_groups,
    prompts,
    security,
    sharing,
    sync_targets,
    tags,
    users,
    version,
    weather,
)

# Import/Export routers
from app.api.v1.endpoints.export_data import router as export_router
from app.api.v1.endpoints.import_data import router as import_router
from app.integrations import router as integrations

# Plus Smart Gateway router (inline .so or httpx proxy depending on PLUS_SERVICE_URL)
from app.plus import plus_api_router
from app.plus._guard import plus_route_guard

api_router = APIRouter()

# Include all endpoint routers
api_router.include_router(auth.router)
api_router.include_router(oidc.router)
api_router.include_router(users.router)
api_router.include_router(journals.router)
api_router.include_router(sharing.router)
api_router.include_router(entries.router)
api_router.include_router(moments.router)
api_router.include_router(goals.router)
api_router.include_router(goals.category_router)
api_router.include_router(moods.router)
api_router.include_router(prompts.router)
api_router.include_router(tags.router)
api_router.include_router(people.router)
api_router.include_router(people_groups.router)
api_router.include_router(analytics.router)
api_router.include_router(media.router)
api_router.include_router(export_router)
api_router.include_router(import_router)
api_router.include_router(health.router)
api_router.include_router(security.router)
api_router.include_router(version.router)
api_router.include_router(instance_config.router)
api_router.include_router(admin.router)
api_router.include_router(license.router)
api_router.include_router(location.router)
api_router.include_router(weather.router)
api_router.include_router(integrations.router)
api_router.include_router(activities.router)
api_router.include_router(activity_groups.router)
api_router.include_router(sync_targets.router)
api_router.include_router(plus_api_router, dependencies=[Depends(plus_route_guard)])
