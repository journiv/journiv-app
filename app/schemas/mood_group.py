"""
Mood group schemas.
"""
import uuid
from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field

from app.schemas.mood import MoodResponse


class MoodGroupBase(BaseModel):
    name: str
    icon: Optional[str] = None
    color_value: Optional[int] = None
    position: int = 0
    user_id: Optional[uuid.UUID] = None


class MoodGroupCreate(BaseModel):
    name: str
    icon: Optional[str] = None
    color_value: Optional[int] = None
    position: Optional[int] = None
    mood_ids: Optional[List[uuid.UUID]] = None


class MoodGroupUpdate(BaseModel):
    name: Optional[str] = None
    icon: Optional[str] = None
    color_value: Optional[int] = None
    position: Optional[int] = None
    mood_ids: Optional[List[uuid.UUID]] = Field(
        default=None,
        description=(
            "Replaces the group's whole mood list. To change only some moods, use "
            "add_mood_ids and remove_mood_ids: they can't undo a change made "
            "elsewhere at the same time."
        ),
    )
    add_mood_ids: Optional[List[uuid.UUID]] = Field(
        default=None,
        description="Moods to add to the end of the group. Can't be combined with mood_ids.",
    )
    remove_mood_ids: Optional[List[uuid.UUID]] = Field(
        default=None,
        description="Moods to remove from the group. Can't be combined with mood_ids.",
    )


class MoodGroupResponse(MoodGroupBase):
    id: uuid.UUID
    created_at: datetime
    updated_at: datetime
    model_config = {"from_attributes": True}


class MoodGroupWithMoodsResponse(MoodGroupResponse):
    moods: List[MoodResponse] = Field(default_factory=list)


class MoodGroupReorderItem(BaseModel):
    id: uuid.UUID
    position: int


class MoodGroupReorderRequest(BaseModel):
    updates: List[MoodGroupReorderItem]


class MoodGroupMoodReorderRequest(BaseModel):
    mood_ids: List[uuid.UUID]
